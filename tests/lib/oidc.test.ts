// Native OIDC (Pocket ID) sign-in: config parsing, PKCE, ID token verification and the
// full route flow (login, link, callback, status) against a throwaway database with a
// mocked identity provider. No third-party auth library is involved.
import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));

import {
  OIDC_BIND_COOKIE,
  checkAllowedGroup,
  clearOidcCachesForTests,
  discoverOidc,
  exchangeCodeForTokens,
  fetchJwks,
  generatePkcePair,
  getOidcConfig,
  isOidcEnabled,
  verifyIdToken,
  verifyIdTokenWithJwks,
  type OidcClaims,
  type OidcConfig,
  type OidcJwk,
} from "@/lib/oidc";
import { isPublicPath } from "@/lib/public-paths";

const { migrateTestDb, removeTestDb } = await import("../helpers/test-db");

const ISSUER = "https://idp.example.test";
const PUBLIC_URL = "https://arca.example.test";
const CLIENT_ID = "arca-client";
const CLIENT_SECRET = "arca-secret";
const AUTH_ENDPOINT = `${ISSUER}/authorize`;
const TOKEN_ENDPOINT = `${ISSUER}/token`;
const JWKS_URI = `${ISSUER}/jwks`;
const USERINFO_ENDPOINT = `${ISSUER}/userinfo`;

const originalFetch = globalThis.fetch;

type KeyObjects = { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject };

function generateKeyPair(type: "rsa"): KeyObjects;
function generateKeyPair(type: "ec"): KeyObjects;
function generateKeyPair(type: "rsa" | "ec"): KeyObjects {
  if (type === "rsa") {
    return crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }) as unknown as KeyObjects;
  }
  return crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }) as unknown as KeyObjects;
}

function publicJwk(keys: KeyObjects, kid: string, extra: Record<string, unknown> = {}): OidcJwk {
  return {
    ...(keys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid,
    use: "sig",
    ...extra,
  };
}

const rsaKeys = generateKeyPair("rsa");
const ecKeys = generateKeyPair("ec");
const rotatedEcKeys = generateKeyPair("ec");
const rsaJwk = publicJwk(rsaKeys, "rsa-1", { alg: "RS256" });
const ecJwk = publicJwk(ecKeys, "ec-1", { alg: "ES256" });
const rotatedEcJwk = publicJwk(rotatedEcKeys, "ec-2", { alg: "ES256" });

function setValidEnv() {
  process.env.OIDC_ISSUER = ISSUER;
  process.env.OIDC_CLIENT_ID = CLIENT_ID;
  process.env.OIDC_CLIENT_SECRET = CLIENT_SECRET;
  process.env.OIDC_PUBLIC_URL = PUBLIC_URL;
  delete process.env.OIDC_DISPLAY_NAME;
  delete process.env.OIDC_ALLOWED_GROUP;
  delete process.env.COOKIE_SECURE;
}

function clearOidcEnv() {
  delete process.env.OIDC_ISSUER;
  delete process.env.OIDC_CLIENT_ID;
  delete process.env.OIDC_CLIENT_SECRET;
  delete process.env.OIDC_PUBLIC_URL;
  delete process.env.OIDC_DISPLAY_NAME;
  delete process.env.OIDC_ALLOWED_GROUP;
  delete process.env.COOKIE_SECURE;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function baseClaims(nonce: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    sub: "subject-1",
    aud: CLIENT_ID,
    iat: now,
    exp: now + 300,
    nonce,
    email: "person@example.test",
    ...overrides,
  };
}

type Alg = "RS256" | "ES256" | "EdDSA";

function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: crypto.KeyObject,
  alg: Alg,
): string {
  const headerPart = Buffer.from(JSON.stringify({ alg, typ: "JWT", ...header })).toString("base64url");
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const input = `${headerPart}.${payloadPart}`;
  let signature: Buffer;
  if (alg === "RS256") signature = crypto.sign("RSA-SHA256", Buffer.from(input), privateKey);
  else if (alg === "ES256") signature = crypto.sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" });
  else signature = crypto.sign(null, Buffer.from(input), privateKey);
  return `${input}.${signature.toString("base64url")}`;
}

function signWithKey(kid: string, payload: Record<string, unknown>, which: "rsa" | "ec" | "rotated-ec" = "rsa"): string {
  if (which === "ec") return signJwt({ kid }, payload, ecKeys.privateKey, "ES256");
  if (which === "rotated-ec") return signJwt({ kid }, payload, rotatedEcKeys.privateKey, "ES256");
  return signJwt({ kid }, payload, rsaKeys.privateKey, "RS256");
}

interface FetchCall {
  url: string;
  init?: RequestInit;
}

const idp = {
  calls: [] as FetchCall[],
  keys: [rsaJwk, ecJwk] as OidcJwk[],
  jwksFor: null as ((call: number) => OidcJwk[]) | null,
  idToken: "",
  accessToken: "access-token-1",
  discovery: null as Record<string, unknown> | null,
  userinfo: null as (() => unknown) | null,
  tokenFails: false,
  userinfoFails: false,
};

function installIdpMock() {
  idp.calls = [];
  idp.keys = [rsaJwk, ecJwk];
  idp.jwksFor = null;
  idp.idToken = "";
  idp.accessToken = "access-token-1";
  idp.discovery = null;
  idp.userinfo = null;
  idp.tokenFails = false;
  idp.userinfoFails = false;
  let jwksCall = 0;

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    idp.calls.push({ url, init });
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return json({
        issuer: ISSUER,
        authorization_endpoint: AUTH_ENDPOINT,
        token_endpoint: TOKEN_ENDPOINT,
        jwks_uri: JWKS_URI,
        userinfo_endpoint: USERINFO_ENDPOINT,
        ...(idp.discovery ?? {}),
      });
    }
    if (url === JWKS_URI) {
      jwksCall += 1;
      return json({ keys: idp.jwksFor ? idp.jwksFor(jwksCall) : idp.keys });
    }
    if (url === TOKEN_ENDPOINT) {
      if (idp.tokenFails) return new Response("server error", { status: 500 });
      return json({
        access_token: idp.accessToken,
        id_token: idp.idToken,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (url === USERINFO_ENDPOINT) {
      if (idp.userinfoFails) return new Response("nope", { status: 401 });
      return json(idp.userinfo ? idp.userinfo() : {});
    }
    return new Response("not found", { status: 404 });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function setCookies(response: Response): string[] {
  return typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
}

function findSetCookie(response: Response, name: string): string | null {
  return setCookies(response).find((cookie) => cookie.startsWith(`${name}=`)) ?? null;
}

function cookieValue(response: Response, name: string): string | null {
  const header = findSetCookie(response, name);
  if (!header) return null;
  const match = header.match(new RegExp(`^${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function callbackRequest(params: Record<string, string>, cookie?: string | null): NextRequest {
  const url = new URL("http://internal.test/api/auth/oidc/callback");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(url, { headers });
}

async function createUser(email: string, passwordHash = "test-password-hash") {
  const { db } = await import("@/db");
  const { users } = await import("@/db/schema");
  const [user] = await db
    .insert(users)
    .values({ email, name: email.split("@")[0], passwordHash, onboardingComplete: true })
    .returning();
  return user;
}

async function signIn(userId: number) {
  const { db } = await import("@/db");
  const { sessions } = await import("@/db/schema");
  const token = `test-session-${crypto.randomUUID()}`;
  await db.insert(sessions).values({
    id: token,
    userId,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  jar.set("session_token", token);
  return token;
}

async function readState(state: string) {
  const { db } = await import("@/db");
  const { oidcStates } = await import("@/db/schema");
  const [row] = await db.select().from(oidcStates).where(eq(oidcStates.state, state));
  return row ?? null;
}

async function startLogin(next = "/") {
  const { GET } = await import("@/app/api/auth/oidc/login/route");
  const url = new URL("http://internal.test/api/auth/oidc/login");
  if (next) url.searchParams.set("next", next);
  const response = await GET(new NextRequest(url));
  expect(response.status).toBe(302);
  const location = response.headers.get("location")!;
  const state = new URL(location).searchParams.get("state")!;
  const bindToken = cookieValue(response, OIDC_BIND_COOKIE)!;
  const row = await readState(state);
  expect(row).not.toBeNull();
  return { response, location, state, bindToken, row: row! };
}

async function completeCallback(
  row: { state: string; nonce: string },
  bindToken: string | null,
  options: {
    claims?: Record<string, unknown>;
    which?: "rsa" | "ec" | "rotated-ec";
    kid?: string;
    cookieOverride?: string | null;
    params?: Record<string, string>;
  } = {},
) {
  const which = options.which ?? "rsa";
  const kid = options.kid ?? (which === "rotated-ec" ? "ec-2" : which === "ec" ? "ec-1" : "rsa-1");
  idp.idToken = signWithKey(kid, baseClaims(row.nonce, options.claims ?? {}), which);
  const cookie =
    options.cookieOverride !== undefined
      ? options.cookieOverride
      : bindToken === null
        ? null
        : `${OIDC_BIND_COOKIE}=${bindToken}`;
  const { GET } = await import("@/app/api/auth/oidc/callback/route");
  return GET(callbackRequest(options.params ?? { code: "auth-code", state: row.state }, cookie));
}

async function linkIdentity(userId: number, subject: string, email: string | null = "linked@example.test") {
  const { db } = await import("@/db");
  const { oidcIdentities } = await import("@/db/schema");
  await db.insert(oidcIdentities).values({ issuer: ISSUER, subject, userId, email });
}

async function startLink() {
  const { POST } = await import("@/app/api/auth/oidc/link/route");
  const response = await POST();
  expect(response.status).toBe(200);
  const body = (await response.json()) as { url: string };
  const state = new URL(body.url).searchParams.get("state")!;
  const bindToken = cookieValue(response, OIDC_BIND_COOKIE)!;
  const row = await readState(state);
  expect(row).not.toBeNull();
  return { response, url: body.url, state, bindToken, row: row! };
}

const config = (): OidcConfig => {
  const value = getOidcConfig();
  if (!value) throw new Error("OIDC config should be valid in this test");
  return value;
};

beforeAll(() => {
  migrateTestDb();
});

afterAll(() => {
  clearOidcEnv();
  globalThis.fetch = originalFetch;
  removeTestDb();
});

beforeEach(async () => {
  setValidEnv();
  clearOidcCachesForTests();
  installIdpMock();
  jar.clear();
  const { db } = await import("@/db");
  db.run(sql.raw("PRAGMA foreign_keys = OFF"));
  for (const table of ["oidc_states", "oidc_identities", "sessions", "mfa_challenges", "users"]) {
    db.run(sql.raw(`DELETE FROM ${table}`));
  }
  db.run(sql.raw("PRAGMA foreign_keys = ON"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getOidcConfig", () => {
  it("requires the four mandatory variables", () => {
    expect(getOidcConfig()).not.toBeNull();
    for (const key of ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_PUBLIC_URL"] as const) {
      const current = process.env[key];
      delete process.env[key];
      expect(getOidcConfig(), key).toBeNull();
      process.env[key] = current;
    }
    process.env.OIDC_CLIENT_ID = "   ";
    expect(getOidcConfig()).toBeNull();
  });

  it("accepts https and loopback http only, stripping trailing slashes", () => {
    process.env.OIDC_ISSUER = `${ISSUER}/`;
    process.env.OIDC_PUBLIC_URL = `${PUBLIC_URL}/`;
    expect(getOidcConfig()).toMatchObject({
      issuer: ISSUER,
      publicUrl: PUBLIC_URL,
      redirectUri: `${PUBLIC_URL}/api/auth/oidc/callback`,
      displayName: "Pocket ID",
    });
    process.env.OIDC_ISSUER = "http://idp.example.test";
    expect(getOidcConfig()).toBeNull();
    process.env.OIDC_ISSUER = "not a url";
    expect(getOidcConfig()).toBeNull();
    process.env.OIDC_ISSUER = "http://localhost:8080/";
    process.env.OIDC_PUBLIC_URL = "http://127.0.0.1:3000/";
    expect(getOidcConfig()).toMatchObject({ issuer: "http://localhost:8080", publicUrl: "http://127.0.0.1:3000" });
    process.env.OIDC_PUBLIC_URL = "http://[::1]:3000/";
    expect(getOidcConfig()).toMatchObject({ publicUrl: "http://[::1]:3000" });
    process.env.OIDC_PUBLIC_URL = "http://arca.example.test";
    expect(getOidcConfig()).toBeNull();
  });

  it("reads the optional display name and allowed group", () => {
    process.env.OIDC_DISPLAY_NAME = "  Casa  ";
    process.env.OIDC_ALLOWED_GROUP = "  arca-users  ";
    expect(getOidcConfig()).toMatchObject({ displayName: "Casa", allowedGroup: "arca-users" });
    expect(isOidcEnabled()).toBe(true);
    clearOidcEnv();
    expect(isOidcEnabled()).toBe(false);
  });
});

describe("generatePkcePair", () => {
  it("creates a 32-byte verifier and its S256 challenge", () => {
    const pair = generatePkcePair();
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(pair.verifier, "base64url")).toHaveLength(32);
    expect(pair.challenge).toBe(crypto.createHash("sha256").update(pair.verifier).digest("base64url"));
    expect(pair.method).toBe("S256");
    expect(generatePkcePair().verifier).not.toBe(pair.verifier);
  });
});

describe("discovery and JWKS", () => {
  it("caches discovery and revalidates endpoints", async () => {
    const cfg = config();
    const discovery = await discoverOidc(cfg);
    expect(discovery).toMatchObject({
      issuer: ISSUER,
      authorizationEndpoint: AUTH_ENDPOINT,
      tokenEndpoint: TOKEN_ENDPOINT,
      jwksUri: JWKS_URI,
      userinfoEndpoint: USERINFO_ENDPOINT,
    });
    await discoverOidc(cfg);
    expect(idp.calls.filter((call) => call.url.includes(".well-known"))).toHaveLength(1);
    clearOidcCachesForTests();
    await discoverOidc(cfg);
    expect(idp.calls.filter((call) => call.url.includes(".well-known"))).toHaveLength(2);

    idp.discovery = { issuer: "https://other.example.test" };
    clearOidcCachesForTests();
    await expect(discoverOidc(config())).rejects.toThrow(/issuer/i);

    idp.discovery = { jwks_uri: "http://idp.example.test/jwks" };
    clearOidcCachesForTests();
    await expect(discoverOidc(config())).rejects.toThrow(/https/i);
  });

  it("rejects a userinfo endpoint that is not https", async () => {
    idp.discovery = { userinfo_endpoint: "http://idp.example.test/userinfo" };
    clearOidcCachesForTests();
    await expect(discoverOidc(config())).rejects.toThrow(/https/i);
  });

  it("fetches and caches JWKS", async () => {
    const keys = await fetchJwks(JWKS_URI);
    expect(keys.map((key) => key.kid)).toEqual(["rsa-1", "ec-1"]);
    await fetchJwks(JWKS_URI);
    expect(idp.calls.filter((call) => call.url === JWKS_URI)).toHaveLength(1);
    await fetchJwks(JWKS_URI, { force: true });
    expect(idp.calls.filter((call) => call.url === JWKS_URI)).toHaveLength(2);
  });
});

describe("verifyIdToken", () => {
  const verifyOptions = (idToken: string, nonce = "nonce-1", jwks = [rsaJwk, ecJwk]) =>
    ({ config: config(), jwks, nonce });

  it("accepts valid RS256 and ES256 tokens", () => {
    const now = Math.floor(Date.now() / 1000);
    const rs = signWithKey("rsa-1", baseClaims("nonce-1"), "rsa");
    expect(verifyIdToken(rs, { ...verifyOptions(rs), nowSec: now }).sub).toBe("subject-1");
    const es = signWithKey("ec-1", baseClaims("nonce-1"), "ec");
    expect(verifyIdToken(es, { ...verifyOptions(es), nowSec: now }).sub).toBe("subject-1");
    const edKeys = crypto.generateKeyPairSync("ed25519") as unknown as KeyObjects;
    const edJwk = publicJwk(edKeys, "ed-1", { crv: "Ed25519" });
    const ed = signJwt({ kid: "ed-1" }, baseClaims("nonce-1"), edKeys.privateKey, "EdDSA");
    expect(verifyIdToken(ed, { config: config(), jwks: [edJwk], nonce: "nonce-1", nowSec: now }).sub).toBe("subject-1");
  });

  it("rejects alg none and HS256", () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(baseClaims("nonce-1"))).toString("base64url");
    const none = `${header}.${payload}.c2ln`;
    expect(() => verifyIdToken(none, verifyOptions(none))).toThrow(/algorithm/i);

    const hsHeader = Buffer.from(JSON.stringify({ alg: "HS256", kid: "rsa-1" })).toString("base64url");
    const input = `${hsHeader}.${payload}`;
    const signature = crypto.createHmac("sha256", "secret").update(input).digest("base64url");
    const hs = `${input}.${signature}`;
    expect(() => verifyIdToken(hs, verifyOptions(hs))).toThrow(/algorithm/i);
  });

  it("rejects a wrong signature, expired token, wrong issuer, wrong audience and wrong nonce", () => {
    const good = signWithKey("rsa-1", baseClaims("nonce-1"), "rsa");
    const parts = good.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].startsWith("A") ? "B" : "A"}${parts[2].slice(1)}`;
    expect(() => verifyIdToken(tampered, verifyOptions(tampered))).toThrow(/signature/i);

    const now = Math.floor(Date.now() / 1000);
    const expired = signWithKey("rsa-1", baseClaims("nonce-1", { exp: now - 61, iat: now - 400 }), "rsa");
    expect(() => verifyIdToken(expired, { ...verifyOptions(expired), nowSec: now })).toThrow(/expired/i);

    const wrongIss = signWithKey("rsa-1", baseClaims("nonce-1", { iss: "https://other.example.test" }), "rsa");
    expect(() => verifyIdToken(wrongIss, verifyOptions(wrongIss))).toThrow(/issuer/i);

    const wrongAud = signWithKey("rsa-1", baseClaims("nonce-1", { aud: "someone-else" }), "rsa");
    expect(() => verifyIdToken(wrongAud, verifyOptions(wrongAud))).toThrow(/audience/i);

    const multiAudWrongAzp = signWithKey("rsa-1", baseClaims("nonce-1", { aud: [CLIENT_ID, "other"], azp: "other" }), "rsa");
    expect(() => verifyIdToken(multiAudWrongAzp, verifyOptions(multiAudWrongAzp))).toThrow(/audience/i);

    const multiAudRightAzp = signWithKey("rsa-1", baseClaims("nonce-1", { aud: [CLIENT_ID, "other"], azp: CLIENT_ID }), "rsa");
    expect(verifyIdToken(multiAudRightAzp, verifyOptions(multiAudRightAzp)).sub).toBe("subject-1");

    const wrongNonce = signWithKey("rsa-1", baseClaims("different-nonce"), "rsa");
    expect(() => verifyIdToken(wrongNonce, verifyOptions(wrongNonce))).toThrow(/nonce/i);

    const missingSub = signWithKey("rsa-1", baseClaims("nonce-1", { sub: "" }), "rsa");
    expect(() => verifyIdToken(missingSub, verifyOptions(missingSub))).toThrow(/sub/i);
  });

  it("rejects a token whose header carries a crit parameter", () => {
    const critToken = signJwt({ kid: "rsa-1", crit: ["exp"] }, baseClaims("nonce-1"), rsaKeys.privateKey, "RS256");
    expect(() => verifyIdToken(critToken, verifyOptions(critToken))).toThrow(/critical/i);
  });

  it("rejects a token issued in the future", () => {
    const now = Math.floor(Date.now() / 1000);
    const future = signWithKey("rsa-1", baseClaims("nonce-1", { iat: now + 3600, exp: now + 7200 }), "rsa");
    expect(() => verifyIdToken(future, { ...verifyOptions(future), nowSec: now })).toThrow(/future/i);
  });

  it("rejects a kid whose JWK has an incompatible key type", () => {
    const wrongTypeJwk: OidcJwk = {
      ...(ecKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "rsa-1",
      use: "sig",
    };
    const token = signWithKey("rsa-1", baseClaims("nonce-1"), "rsa");
    expect(() => verifyIdToken(token, { config: config(), jwks: [wrongTypeJwk], nonce: "nonce-1" })).toThrow(
      /signing key/i,
    );
  });

  it("refreshes JWKS once when the signing kid is unknown", async () => {
    const cfg = config();
    idp.jwksFor = (call) => (call === 1 ? [rsaJwk, ecJwk] : [rsaJwk, ecJwk, rotatedEcJwk]);
    const token = signWithKey("ec-2", baseClaims("nonce-1"), "rotated-ec");
    const claims = await verifyIdTokenWithJwks(token, { config: cfg, jwksUri: JWKS_URI, nonce: "nonce-1" });
    expect(claims.sub).toBe("subject-1");
    expect(idp.calls.filter((call) => call.url === JWKS_URI)).toHaveLength(2);
  });
});

describe("checkAllowedGroup and token exchange", () => {
  it("checks claims.groups and falls back to userinfo only when groups is absent", async () => {
    const claims = { sub: "subject-1", groups: ["other", " arca-users "] } as Pick<OidcClaims, "sub" | "groups">;
    await expect(checkAllowedGroup(claims, "arca-users")).resolves.toBe(true);
    await expect(checkAllowedGroup(claims, "missing")).resolves.toBe(false);
    await expect(checkAllowedGroup({ sub: "subject-1" }, null)).resolves.toBe(true);

    idp.userinfo = () => ({ sub: "subject-1", groups: ["arca-users"] });
    await expect(
      checkAllowedGroup({ sub: "subject-1" }, "arca-users", {
        userinfoEndpoint: USERINFO_ENDPOINT,
        accessToken: "token-1",
      }),
    ).resolves.toBe(true);
    const userinfoCall = idp.calls.find((call) => call.url === USERINFO_ENDPOINT)!;
    expect(new Headers(userinfoCall.init?.headers).get("authorization")).toBe("Bearer token-1");
    await expect(
      checkAllowedGroup({ sub: "subject-1" }, "arca-users", { userinfoEndpoint: USERINFO_ENDPOINT }),
    ).resolves.toBe(false);

    idp.userinfo = () => ({ sub: "someone-else", groups: ["arca-users"] });
    clearOidcCachesForTests();
    await expect(
      checkAllowedGroup({ sub: "subject-1" }, "arca-users", {
        userinfoEndpoint: USERINFO_ENDPOINT,
        accessToken: "token-1",
      }),
    ).resolves.toBe(false);
  });

  it("treats a non-array groups claim as absent and fails closed without userinfo groups", async () => {
    const claims = { sub: "subject-1", groups: "arca-users" };
    idp.userinfo = () => ({ sub: "subject-1", groups: ["arca-users"] });
    await expect(
      checkAllowedGroup(claims, "arca-users", {
        userinfoEndpoint: USERINFO_ENDPOINT,
        accessToken: "token-1",
      }),
    ).resolves.toBe(true);

    idp.userinfo = () => ({ sub: "subject-1" });
    await expect(
      checkAllowedGroup(claims, "arca-users", {
        userinfoEndpoint: USERINFO_ENDPOINT,
        accessToken: "token-1",
      }),
    ).resolves.toBe(false);
  });

  it("posts the PKCE token exchange form", async () => {
    idp.idToken = "ignored.in.token";
    const result = await exchangeCodeForTokens({
      config: config(),
      tokenEndpoint: TOKEN_ENDPOINT,
      code: "the-code",
      codeVerifier: "the-verifier",
    });
    expect(result).toMatchObject({ idToken: "ignored.in.token", accessToken: "access-token-1" });
    const call = idp.calls.find((entry) => entry.url === TOKEN_ENDPOINT)!;
    expect(call.init?.method).toBe("POST");
    const body = new URLSearchParams(String(call.init?.body));
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: `${PUBLIC_URL}/api/auth/oidc/callback`,
      code_verifier: "the-verifier",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
  });
});

describe("OIDC routes", () => {
  it("keeps only login and callback public", () => {
    expect(isPublicPath("/api/auth/oidc/login")).toBe(true);
    expect(isPublicPath("/api/auth/oidc/callback")).toBe(true);
    expect(isPublicPath("/api/auth/oidc/link")).toBe(false);
    expect(isPublicPath("/api/auth/oidc/status")).toBe(false);
  });

  it("returns 404 on the config-gated endpoints when OIDC is disabled", async () => {
    clearOidcEnv();
    const user = await createUser("disabled@example.test");
    await signIn(user.id);

    const login = await import("@/app/api/auth/oidc/login/route");
    const link = await import("@/app/api/auth/oidc/link/route");
    const callback = await import("@/app/api/auth/oidc/callback/route");
    const status = await import("@/app/api/auth/oidc/status/route");

    const loginResponse = await login.GET(new NextRequest("http://internal.test/api/auth/oidc/login"));
    expect(loginResponse.status).toBe(404);
    expect(await loginResponse.json()).toEqual({ error: "OIDC not configured" });
    expect((await link.POST()).status).toBe(404);
    expect((await link.DELETE()).status).toBe(404);
    expect((await callback.GET(callbackRequest({ code: "x", state: "y" }))).status).toBe(404);
    const statusResponse = await status.GET();
    expect(statusResponse.status).toBe(200);
    expect(await statusResponse.json()).toMatchObject({ enabled: false, displayName: "Pocket ID", linked: false });
  });

  it("redirects to the authorization endpoint with PKCE and completes a linked login", async () => {
    const user = await createUser("login@example.test");
    await linkIdentity(user.id, "subject-1", "linked@example.test");

    const login = await startLogin("/settings?panel=import");
    const authUrl = new URL(login.location);
    expect(`${authUrl.origin}${authUrl.pathname}`).toBe(AUTH_ENDPOINT);
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${PUBLIC_URL}/api/auth/oidc/callback`);
    expect(authUrl.searchParams.get("scope")).toBe("openid email profile");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("state")).toBe(login.state);
    expect(authUrl.searchParams.get("nonce")).toBe(login.row.nonce);
    expect(authUrl.searchParams.get("code_challenge")).toBe(
      crypto.createHash("sha256").update(login.row.codeVerifier).digest("base64url"),
    );

    const bindCookie = findSetCookie(login.response, OIDC_BIND_COOKIE)!;
    expect(bindCookie).toContain(`Path=/api/auth/oidc/callback`);
    expect(bindCookie).toContain("HttpOnly");
    expect(bindCookie).toMatch(/SameSite=Lax/i);
    expect(bindCookie).toContain("Max-Age=600");
    expect(login.row.bindHash).toBe(crypto.createHash("sha256").update(login.bindToken).digest("hex"));

    const callback = await completeCallback(login.row, login.bindToken);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${PUBLIC_URL}/settings?panel=import`);
    expect(jar.has("session_token")).toBe(true);
    const cleared = findSetCookie(callback, OIDC_BIND_COOKIE);
    expect(cleared).toMatch(new RegExp(`^${OIDC_BIND_COOKIE}=;`));
    expect(cleared).toContain("Max-Age=0");

    const { db } = await import("@/db");
    const { sessions } = await import("@/db/schema");
    expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(1);
    expect(await readState(login.state)).toBeNull();

    const tokenCall = idp.calls.find((call) => call.url === TOKEN_ENDPOINT)!;
    const tokenBody = new URLSearchParams(String(tokenCall.init?.body));
    expect(tokenBody.get("code_verifier")).toBe(login.row.codeVerifier);
    expect(tokenBody.get("redirect_uri")).toBe(`${PUBLIC_URL}/api/auth/oidc/callback`);
  });

  it("sanitizes next and redirects through OIDC_PUBLIC_URL", async () => {
    const user = await createUser("next@example.test");
    await linkIdentity(user.id, "subject-1");
    const login = await startLogin("https://evil.test/phish");
    expect(login.row.redirectTo).toBe("/");
    const callback = await completeCallback(login.row, login.bindToken);
    expect(callback.headers.get("location")).toBe(`${PUBLIC_URL}/`);
  });

  it("does not auto-link an unknown subject by email", async () => {
    const user = await createUser("person@example.test");
    const login = await startLogin();
    const callback = await completeCallback(login.row, login.bindToken, {
      claims: { sub: "never-seen-subject", email: user.email },
    });
    expect(callback.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=unlinked`);
    const { db } = await import("@/db");
    const { oidcIdentities, sessions } = await import("@/db/schema");
    expect(await db.select().from(oidcIdentities)).toHaveLength(0);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(jar.has("session_token")).toBe(false);
  });

  it("enforces the allowed group from id_token claims or userinfo", async () => {
    process.env.OIDC_ALLOWED_GROUP = "arca-users";
    const user = await createUser("group@example.test");
    await linkIdentity(user.id, "subject-1");

    const login = await startLogin();
    expect(new URL(login.location).searchParams.get("scope")).toBe("openid email profile groups");
    const allowed = await completeCallback(login.row, login.bindToken, { claims: { groups: ["other", " arca-users "] } });
    expect(allowed.headers.get("location")).toBe(`${PUBLIC_URL}/`);
    expect(jar.has("session_token")).toBe(true);

    jar.clear();
    const forbiddenLogin = await startLogin();
    const forbidden = await completeCallback(forbiddenLogin.row, forbiddenLogin.bindToken, {
      claims: { groups: ["other"] },
    });
    expect(forbidden.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=forbidden`);

    jar.clear();
    const wrongUser = await createUser("group2@example.test");
    await linkIdentity(wrongUser.id, "subject-2");
    idp.userinfo = () => ({ sub: "subject-2", groups: ["arca-users"] });
    const userinfoLogin = await startLogin();
    const principal = await completeCallback(userinfoLogin.row, userinfoLogin.bindToken, {
      claims: { sub: "subject-2", groups: undefined },
    });
    expect(principal.headers.get("location")).toBe(`${PUBLIC_URL}/`);
    const userinfoCall = idp.calls.find((call) => call.url === USERINFO_ENDPOINT);
    expect(new Headers(userinfoCall?.init?.headers).get("authorization")).toBe("Bearer access-token-1");
    expect(jar.has("session_token")).toBe(true);

    jar.clear();
    idp.userinfo = () => ({ sub: "subject-2" });
    const missingGroupLogin = await startLogin();
    const missingGroup = await completeCallback(missingGroupLogin.row, missingGroupLogin.bindToken, {
      claims: { sub: "subject-2", groups: undefined },
    });
    expect(missingGroup.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=forbidden`);
    expect(jar.has("session_token")).toBe(false);
  });

  it("consumes a state once and rejects replays, missing or mismatched bind cookies", async () => {
    const user = await createUser("replay@example.test");
    await linkIdentity(user.id, "subject-1");

    const login = await startLogin();
    const first = await completeCallback(login.row, login.bindToken);
    expect(first.headers.get("location")).toBe(`${PUBLIC_URL}/`);
    const replay = await completeCallback(login.row, login.bindToken);
    expect(replay.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=expired`);

    const noBind = await startLogin();
    const missingCookie = await completeCallback(noBind.row, null);
    expect(missingCookie.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=expired`);

    const wrongBind = await startLogin();
    const mismatched = await completeCallback(wrongBind.row, "wrong-bind-token");
    expect(mismatched.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=expired`);
    expect(jar.has("session_token")).toBe(true); // the first successful login is untouched
  });

  it("sends a link callback without an active session back to the login page", async () => {
    const user = await createUser("nosession@example.test");
    await signIn(user.id);
    const link = await startLink();
    expect(link.row.mode).toBe("link");

    jar.clear();
    const callback = await completeCallback(link.row, link.bindToken, { claims: { sub: "sub-nosession" } });
    expect(callback.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=expired`);

    const { db } = await import("@/db");
    const { oidcIdentities } = await import("@/db/schema");
    expect(await db.select().from(oidcIdentities)).toHaveLength(0);
  });

  it("rejects a callback whose state row has expired", async () => {
    const user = await createUser("expiredstate@example.test");
    await linkIdentity(user.id, "subject-1");
    const login = await startLogin();

    const { db } = await import("@/db");
    const { oidcStates } = await import("@/db/schema");
    await db
      .update(oidcStates)
      .set({ expiresAt: "2000-01-01 00:00:00" })
      .where(eq(oidcStates.state, login.state));

    const callback = await completeCallback(login.row, login.bindToken);
    expect(callback.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=expired`);
    expect(jar.has("session_token")).toBe(false);
  });

  it("links an account only for the authenticated user and reports conflicts", async () => {
    const alice = await createUser("alice@example.test");
    const bob = await createUser("bob@example.test");

    const { POST, DELETE } = await import("@/app/api/auth/oidc/link/route");
    expect((await POST()).status).toBe(401);
    expect((await DELETE()).status).toBe(401);

    await signIn(alice.id);
    const firstLink = await startLink();
    expect(firstLink.row).toMatchObject({ mode: "link", userId: alice.id, redirectTo: "/settings?panel=security" });
    expect(new URL(firstLink.url).searchParams.get("code_challenge_method")).toBe("S256");
    const linked = await completeCallback(firstLink.row, firstLink.bindToken, {
      claims: { sub: "sub-alice", email: "alice@idp.test" },
    });
    expect(linked.headers.get("location")).toBe(`${PUBLIC_URL}/settings?panel=security&oidc=linked`);

    const { db } = await import("@/db");
    const { oidcIdentities, users } = await import("@/db/schema");
    let identities = await db.select().from(oidcIdentities);
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({ issuer: ISSUER, subject: "sub-alice", userId: alice.id, email: "alice@idp.test" });

    // Linking another subject replaces alice's earlier one for this issuer.
    const secondLink = await startLink();
    const replaced = await completeCallback(secondLink.row, secondLink.bindToken, {
      claims: { sub: "sub-alice-2", email: "alice2@idp.test" },
    });
    expect(replaced.headers.get("location")).toBe(`${PUBLIC_URL}/settings?panel=security&oidc=linked`);
    identities = await db.select().from(oidcIdentities);
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({ subject: "sub-alice-2", userId: alice.id });

    // A subject owned by bob cannot be linked to alice.
    await linkIdentity(bob.id, "sub-bob", "bob@idp.test");
    const conflictLink = await startLink();
    const conflict = await completeCallback(conflictLink.row, conflictLink.bindToken, {
      claims: { sub: "sub-bob" },
    });
    expect(conflict.headers.get("location")).toBe(`${PUBLIC_URL}/settings?panel=security&oidc=already_linked`);
    const bobRow = (await db.select().from(oidcIdentities)).find((row) => row.subject === "sub-bob");
    expect(bobRow?.userId).toBe(bob.id);

    const before = (await db.select().from(users).where(eq(users.id, alice.id)))[0].passwordHash;
    const deleted = await DELETE();
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    const aliceIdentities = (await db.select().from(oidcIdentities)).filter((row) => row.userId === alice.id);
    expect(aliceIdentities).toHaveLength(0);
    const after = (await db.select().from(users).where(eq(users.id, alice.id)))[0].passwordHash;
    expect(after).toBe(before);
  });

  it("reports status for the signed-in account", async () => {
    const { GET } = await import("@/app/api/auth/oidc/status/route");
    expect((await GET()).status).toBe(401);

    const user = await createUser("status@example.test");
    await signIn(user.id);
    process.env.OIDC_DISPLAY_NAME = "Casa";
    const unlinked = await GET();
    expect(unlinked.status).toBe(200);
    expect(await unlinked.json()).toMatchObject({
      enabled: true,
      displayName: "Casa",
      linked: false,
      linkedEmail: null,
      linkedAt: null,
    });

    await linkIdentity(user.id, "subject-1", "linked@example.test");
    const linked = await GET();
    const body = (await linked.json()) as { linked: boolean; linkedEmail: string; linkedAt: string };
    expect(body.linked).toBe(true);
    expect(body.linkedEmail).toBe("linked@example.test");
    expect(body.linkedAt).toBeTruthy();
  });

  it("rotates JWKS on an unknown kid during the callback", async () => {
    const user = await createUser("rotate@example.test");
    await linkIdentity(user.id, "subject-1");
    const login = await startLogin();
    idp.jwksFor = (call) => (call === 1 ? [rsaJwk, ecJwk] : [rsaJwk, ecJwk, rotatedEcJwk]);
    const callback = await completeCallback(login.row, login.bindToken, {
      which: "rotated-ec",
      kid: "ec-2",
    });
    expect(callback.headers.get("location")).toBe(`${PUBLIC_URL}/`);
    expect(idp.calls.filter((call) => call.url === JWKS_URI)).toHaveLength(2);
  });

  it("handles discovery failure on login and link", async () => {
    const loginRoute = await import("@/app/api/auth/oidc/login/route");
    idp.discovery = { issuer: "https://wrong.example.test" };
    const loginResponse = await loginRoute.GET(new NextRequest("http://internal.test/api/auth/oidc/login"));
    expect(loginResponse.status).toBe(302);
    expect(loginResponse.headers.get("location")).toBe(`${PUBLIC_URL}/login?oidc=error`);

    clearOidcCachesForTests();
    const user = await createUser("discovery@example.test");
    await signIn(user.id);
    const { POST } = await import("@/app/api/auth/oidc/link/route");
    expect((await POST()).status).toBe(502);
  });
});
