import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as cryptoVerify,
  type webcrypto,
} from "node:crypto";

// Native OpenID Connect helpers for Pocket ID (or any spec-compliant provider).
// No third-party auth dependency: discovery, JWKS and JWT verification use Node's
// built-in crypto/fetch only. Env vars are read on every call so tests and config
// reloads see changes without a module reload.

export const OIDC_BIND_COOKIE = "oidc_bind";
export const OIDC_BIND_COOKIE_PATH = "/api/auth/oidc/callback";
export const OIDC_STATE_TTL_MINUTES = 10;

const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  redirectUri: string;
  displayName: string;
  allowedGroup?: string;
}

export interface OidcDiscovery {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  userinfoEndpoint?: string;
}

export interface OidcJwk {
  kid?: string;
  kty?: string;
  use?: string;
  crv?: string;
  alg?: string;
  [key: string]: unknown;
}

export interface OidcClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat?: number;
  nonce: string;
  azp?: string;
  email?: string;
  groups?: unknown;
  [key: string]: unknown;
}

export interface OidcTokenResult {
  idToken: string;
  accessToken: string;
  tokenType: string | null;
  expiresIn: number | null;
}

export class OidcError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "OidcError";
    this.code = code;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function normalizeConfiguredUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(stripped);
  } catch {
    return null;
  }
  if (!url.hostname || url.username || url.password) return null;
  if (url.protocol === "https:") return stripped;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return stripped;
  return null;
}

export function getOidcConfig(): OidcConfig | null {
  const issuer = normalizeConfiguredUrl(process.env.OIDC_ISSUER);
  const publicUrl = normalizeConfiguredUrl(process.env.OIDC_PUBLIC_URL);
  const clientId = process.env.OIDC_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.OIDC_CLIENT_SECRET?.trim() ?? "";
  if (!issuer || !publicUrl || !clientId || !clientSecret) return null;

  const displayName = process.env.OIDC_DISPLAY_NAME?.trim() || "Pocket ID";
  const allowedGroup = process.env.OIDC_ALLOWED_GROUP?.trim() || undefined;
  return {
    issuer,
    clientId,
    clientSecret,
    publicUrl,
    redirectUri: `${publicUrl}${OIDC_BIND_COOKIE_PATH}`,
    displayName,
    ...(allowedGroup ? { allowedGroup } : {}),
  };
}

export function isOidcEnabled(): boolean {
  return getOidcConfig() !== null;
}

export function generateRandomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function timingSafeStringEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function generatePkcePair(): { verifier: string; challenge: string; method: "S256" } {
  const verifier = generateRandomToken(32);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, method: "S256" };
}

export function oidcScope(config: Pick<OidcConfig, "allowedGroup">): string {
  return config.allowedGroup ? "openid email profile groups" : "openid email profile";
}

export function buildRedirectUrl(config: Pick<OidcConfig, "publicUrl">, path: string): string {
  return `${config.publicUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

export function oidcBindCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.COOKIE_SECURE === "true",
    path: OIDC_BIND_COOKIE_PATH,
    maxAge: OIDC_STATE_TTL_MINUTES * 60,
  };
}

/** SQLite `datetime('now')`-shaped UTC timestamp, matching the purge/expiry SQL. */
export function oidcStateExpiry(minutes = OIDC_STATE_TTL_MINUTES): string {
  const date = new Date(Date.now() + minutes * 60_000);
  return date.toISOString().replace("T", " ").slice(0, 19);
}

export function isOidcStateExpired(expiresAt: string, nowMs = Date.now()): boolean {
  const normalized = expiresAt.includes("T") ? expiresAt : `${expiresAt.replace(" ", "T")}Z`;
  const time = Date.parse(normalized);
  if (!Number.isFinite(time)) return true;
  return time <= nowMs;
}

export function buildAuthorizationUrl(
  config: OidcConfig,
  discovery: Pick<OidcDiscovery, "authorizationEndpoint">,
  params: { state: string; nonce: string; codeChallenge: string },
): string {
  const url = new URL(discovery.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", `${config.publicUrl}${OIDC_BIND_COOKIE_PATH}`);
  url.searchParams.set("scope", oidcScope(config));
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

// ─── Discovery and JWKS caches ──────────────────────────────────────────────

const discoveryCache = new Map<string, { value: OidcDiscovery; expiresAt: number }>();
const jwksCache = new Map<string, { value: OidcJwk[]; expiresAt: number }>();

export function clearOidcCachesForTests(): void {
  discoveryCache.clear();
  jwksCache.clear();
}

function validateEndpointUrl(raw: unknown, config: OidcConfig, name: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new OidcError("invalid_discovery", `Missing ${name}`);
  }
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OidcError("invalid_discovery", `${name} is not a valid URL`);
  }
  if (!url.hostname || url.username || url.password) {
    throw new OidcError("invalid_discovery", `${name} is not a valid URL`);
  }
  const issuerIsLoopback = isLoopbackHost(new URL(config.issuer).hostname);
  const allowed =
    url.protocol === "https:" ||
    (issuerIsLoopback && url.protocol === "http:" && isLoopbackHost(url.hostname));
  if (!allowed) throw new OidcError("invalid_discovery", `${name} must use https`);
  return value;
}

export async function discoverOidc(config: OidcConfig, options: { force?: boolean } = {}): Promise<OidcDiscovery> {
  const now = Date.now();
  if (!options.force) {
    const cached = discoveryCache.get(config.issuer);
    if (cached && cached.expiresAt > now) return cached.value;
  }

  let response: Response;
  try {
    response = await fetch(`${config.issuer}/.well-known/openid-configuration`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new OidcError("discovery_failed", error instanceof Error ? error.message : "Discovery request failed");
  }
  if (!response.ok) throw new OidcError("discovery_failed", `Discovery returned ${response.status}`);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OidcError("invalid_discovery", "Discovery response is not JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new OidcError("invalid_discovery", "Discovery response is not an object");
  }
  const data = body as Record<string, unknown>;
  const issuer = typeof data.issuer === "string" ? data.issuer.trim().replace(/\/+$/, "") : "";
  if (issuer !== config.issuer) throw new OidcError("invalid_discovery", "Discovery issuer does not match");

  const authorizationEndpoint = validateEndpointUrl(data.authorization_endpoint, config, "authorization_endpoint");
  const tokenEndpoint = validateEndpointUrl(data.token_endpoint, config, "token_endpoint");
  const jwksUri = validateEndpointUrl(data.jwks_uri, config, "jwks_uri");
  const userinfoEndpoint =
    typeof data.userinfo_endpoint === "string" && data.userinfo_endpoint.trim()
      ? validateEndpointUrl(data.userinfo_endpoint, config, "userinfo_endpoint")
      : undefined;

  const discovery: OidcDiscovery = {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    jwksUri,
    ...(userinfoEndpoint ? { userinfoEndpoint } : {}),
  };
  discoveryCache.set(config.issuer, { value: discovery, expiresAt: Date.now() + CACHE_TTL_MS });
  return discovery;
}

export async function fetchJwks(jwksUri: string, options: { force?: boolean } = {}): Promise<OidcJwk[]> {
  const now = Date.now();
  if (!options.force) {
    const cached = jwksCache.get(jwksUri);
    if (cached && cached.expiresAt > now) return cached.value;
  }

  let response: Response;
  try {
    response = await fetch(jwksUri, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new OidcError("jwks_failed", error instanceof Error ? error.message : "JWKS request failed");
  }
  if (!response.ok) throw new OidcError("jwks_failed", `JWKS returned ${response.status}`);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OidcError("jwks_failed", "JWKS response is not JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new OidcError("jwks_failed", "JWKS response is not an object");
  }
  const keys = (body as { keys?: unknown }).keys;
  if (!Array.isArray(keys)) throw new OidcError("jwks_failed", "JWKS response has no keys");
  const parsed = keys.filter(
    (key): key is OidcJwk => !!key && typeof key === "object" && !Array.isArray(key),
  );
  jwksCache.set(jwksUri, { value: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
  return parsed;
}

// ─── ID token verification ──────────────────────────────────────────────────

function decodeJwtSegment(segment: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new OidcError("invalid_token", `${what} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OidcError("invalid_token", `${what} is not an object`);
  }
  return parsed as Record<string, unknown>;
}

function isKeyCompatible(jwk: OidcJwk, alg: string): boolean {
  if (jwk.use !== undefined && jwk.use !== "sig") return false;
  if (alg === "RS256") return jwk.kty === "RSA";
  if (alg === "ES256") return jwk.kty === "EC" && jwk.crv === "P-256";
  if (alg === "EdDSA") return jwk.kty === "OKP" && jwk.crv === "Ed25519";
  return false;
}

export interface VerifyIdTokenOptions {
  config: Pick<OidcConfig, "issuer" | "clientId">;
  jwks: OidcJwk[] | { keys: OidcJwk[] };
  nonce: string;
  nowSec?: number;
}

export function verifyIdToken(idToken: string, options: VerifyIdTokenOptions): OidcClaims {
  if (typeof idToken !== "string") throw new OidcError("invalid_token", "Missing ID token");
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new OidcError("invalid_token", "Expected three segments");
  if (parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw new OidcError("invalid_token", "Segments must be base64url");
  }
  const [headerPart, payloadPart, signaturePart] = parts;

  const header = decodeJwtSegment(headerPart, "Header");
  const alg = header.alg;
  if (alg !== "RS256" && alg !== "ES256" && alg !== "EdDSA") {
    throw new OidcError("unsupported_alg", "Unsupported signing algorithm");
  }
  // RFC 8725 §3.11: a "crit" header names extensions the recipient must understand. We
  // implement none, so any token carrying it is rejected instead of ignoring the hint.
  if (header.crit !== undefined) {
    throw new OidcError("invalid_token", "Unsupported critical header parameter");
  }
  if (header.kid !== undefined && typeof header.kid !== "string") {
    throw new OidcError("invalid_token", "Invalid kid");
  }

  const jwks = Array.isArray(options.jwks) ? options.jwks : options.jwks.keys;
  const compatible = (Array.isArray(jwks) ? jwks : []).filter((key) => isKeyCompatible(key, alg));
  let candidates: OidcJwk[];
  if (typeof header.kid === "string") {
    candidates = compatible.filter((key) => key.kid === header.kid);
  } else {
    candidates = compatible;
    if (candidates.length !== 1) {
      throw new OidcError("unknown_kid", "No unique signing key matches");
    }
  }
  if (candidates.length === 0) throw new OidcError("unknown_kid", "No signing key matches");

  const signingInput = `${headerPart}.${payloadPart}`;
  const data = Buffer.from(signingInput, "utf8");
  const signature = Buffer.from(signaturePart, "base64url");
  let verified = false;
  for (const jwk of candidates) {
    try {
      const key = createPublicKey({ key: jwk as unknown as webcrypto.JsonWebKey, format: "jwk" });
      if (alg === "RS256") {
        verified = cryptoVerify("RSA-SHA256", data, key, signature);
      } else if (alg === "ES256") {
        verified = cryptoVerify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
      } else {
        verified = cryptoVerify(null, data, key, signature);
      }
      if (verified) break;
    } catch {
      verified = false;
    }
  }
  if (!verified) throw new OidcError("invalid_signature", "Signature verification failed");

  const payload = decodeJwtSegment(payloadPart, "Payload");

  const issuer = typeof payload.iss === "string" ? payload.iss.trim().replace(/\/+$/, "") : "";
  if (issuer !== options.config.issuer) throw new OidcError("invalid_claims", "Issuer mismatch");

  const aud = payload.aud;
  let audienceOk = false;
  if (typeof aud === "string") {
    audienceOk = aud === options.config.clientId;
  } else if (Array.isArray(aud) && aud.every((entry): entry is string => typeof entry === "string")) {
    audienceOk = aud.includes(options.config.clientId);
    if (aud.length > 1) audienceOk = audienceOk && payload.azp === options.config.clientId;
  }
  if (!audienceOk) throw new OidcError("invalid_claims", "Audience mismatch");

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new OidcError("invalid_claims", "Missing exp");
  }
  if (!(nowSec < payload.exp + 60)) throw new OidcError("token_expired", "Token expired");
  if (payload.iat !== undefined) {
    if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
      throw new OidcError("invalid_claims", "Invalid iat");
    }
    if (payload.iat > nowSec + 60) throw new OidcError("invalid_claims", "Token issued in the future");
  }
  if (typeof payload.nonce !== "string" || !timingSafeStringEqual(payload.nonce, options.nonce)) {
    throw new OidcError("invalid_claims", "Nonce mismatch");
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim()) {
    throw new OidcError("invalid_claims", "Missing sub");
  }
  return payload as OidcClaims;
}

/** Verify with cached JWKS, forcing one refresh when the signing kid is unknown. */
export async function verifyIdTokenWithJwks(
  idToken: string,
  options: {
    config: Pick<OidcConfig, "issuer" | "clientId">;
    jwksUri: string;
    nonce: string;
    nowSec?: number;
  },
): Promise<OidcClaims> {
  const jwks = await fetchJwks(options.jwksUri);
  try {
    return verifyIdToken(idToken, {
      config: options.config,
      jwks,
      nonce: options.nonce,
      nowSec: options.nowSec,
    });
  } catch (error) {
    if (!(error instanceof OidcError) || error.code !== "unknown_kid") throw error;
  }
  const refreshed = await fetchJwks(options.jwksUri, { force: true });
  return verifyIdToken(idToken, {
    config: options.config,
    jwks: refreshed,
    nonce: options.nonce,
    nowSec: options.nowSec,
  });
}

function groupsMatch(groups: unknown, allowedGroup: string): boolean | null {
  if (!Array.isArray(groups) || !groups.every((entry): entry is string => typeof entry === "string")) {
    return null;
  }
  return groups.some((entry) => entry.trim() === allowedGroup);
}

export async function checkAllowedGroup(
  claims: Pick<OidcClaims, "sub" | "groups">,
  allowedGroup: string | null | undefined,
  options: { userinfoEndpoint?: string | null; accessToken?: string | null } = {},
): Promise<boolean> {
  if (!allowedGroup) return true;

  const fromClaims = groupsMatch(claims.groups, allowedGroup);
  if (fromClaims !== null) return fromClaims;

  const { userinfoEndpoint, accessToken } = options;
  if (!userinfoEndpoint || !accessToken) return false;

  try {
    const response = await fetch(userinfoEndpoint, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    const userinfo = body as Record<string, unknown>;
    if (userinfo.sub !== claims.sub) return false;
    return groupsMatch(userinfo.groups, allowedGroup) === true;
  } catch {
    // Fail closed: a failed userinfo call never proves membership.
    return false;
  }
}

export async function exchangeCodeForTokens(input: {
  config: OidcConfig;
  tokenEndpoint: string;
  code: string;
  codeVerifier: string;
}): Promise<OidcTokenResult> {
  const { config, tokenEndpoint, code, codeVerifier } = input;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: `${config.publicUrl}${OIDC_BIND_COOKIE_PATH}`,
    code_verifier: codeVerifier,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  let response: Response;
  try {
    response = await fetch(tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new OidcError("token_exchange_failed", error instanceof Error ? error.message : "Token request failed");
  }
  if (!response.ok) throw new OidcError("token_exchange_failed", `Token endpoint returned ${response.status}`);

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new OidcError("token_exchange_failed", "Token response is not JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new OidcError("token_exchange_failed", "Token response is not an object");
  }
  const tokens = data as Record<string, unknown>;
  if (typeof tokens.id_token !== "string" || !tokens.id_token) {
    throw new OidcError("token_exchange_failed", "Token response has no id_token");
  }
  if (typeof tokens.access_token !== "string" || !tokens.access_token) {
    throw new OidcError("token_exchange_failed", "Token response has no access_token");
  }
  return {
    idToken: tokens.id_token,
    accessToken: tokens.access_token,
    tokenType: typeof tokens.token_type === "string" ? tokens.token_type : null,
    expiresIn: typeof tokens.expires_in === "number" ? tokens.expires_in : null,
  };
}
