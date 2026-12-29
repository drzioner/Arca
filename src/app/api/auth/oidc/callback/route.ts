import { NextResponse, type NextRequest } from "next/server";
import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { oidcIdentities, oidcStates } from "@/db/schema";
import { createSession, getCurrentUser } from "@/lib/auth";
import { safeNextPath } from "@/lib/safe-redirect";
import {
  OIDC_BIND_COOKIE,
  buildRedirectUrl,
  checkAllowedGroup,
  discoverOidc,
  exchangeCodeForTokens,
  getOidcConfig,
  isOidcStateExpired,
  oidcBindCookieOptions,
  sha256Hex,
  timingSafeStringEqual,
  verifyIdTokenWithJwks,
  type OidcConfig,
} from "@/lib/oidc";

const LOGIN_TARGET = "/login";
const SECURITY_TARGET = "/settings?panel=security";

function appendQuery(path: string, key: string, value: string): string {
  const url = new URL(path, "http://arca.invalid");
  url.searchParams.set(key, value);
  return `${url.pathname}${url.search}`;
}

function clearBindCookie(response: NextResponse): NextResponse {
  response.cookies.set(OIDC_BIND_COOKIE, "", { ...oidcBindCookieOptions(), maxAge: 0 });
  return response;
}

function redirectTo(config: OidcConfig, path: string): NextResponse {
  return clearBindCookie(NextResponse.redirect(buildRedirectUrl(config, path), 302));
}

function redirectNotice(config: OidcConfig, mode: string | null | undefined, notice: string): NextResponse {
  const target = mode === "link" ? SECURITY_TARGET : LOGIN_TARGET;
  return redirectTo(config, appendQuery(target, "oidc", notice));
}

/** Finishes login or account linking after the provider redirects back with a code. */
export async function GET(request: NextRequest) {
  const config = getOidcConfig();
  if (!config) {
    return clearBindCookie(NextResponse.json({ error: "OIDC not configured" }, { status: 404 }));
  }

  const stateParam = request.nextUrl.searchParams.get("state");
  const stored = stateParam
    ? db.transaction((tx) => {
        const [row] = tx.select().from(oidcStates).where(eq(oidcStates.state, stateParam)).limit(1).all();
        if (row) tx.delete(oidcStates).where(eq(oidcStates.state, stateParam)).run();
        return row ?? null;
      })
    : null;

  const mode = stored?.mode ?? null;
  if (!stored) return redirectNotice(config, mode, "expired");

  const bindToken = request.cookies.get(OIDC_BIND_COOKIE)?.value;
  if (!bindToken || !timingSafeStringEqual(sha256Hex(bindToken), stored.bindHash)) {
    return redirectNotice(config, mode, "expired");
  }
  if (isOidcStateExpired(stored.expiresAt)) return redirectNotice(config, mode, "expired");

  const code = request.nextUrl.searchParams.get("code");
  if (request.nextUrl.searchParams.has("error") || !code) {
    return redirectNotice(config, mode, "error");
  }

  let discovery;
  try {
    discovery = await discoverOidc(config);
  } catch {
    return redirectNotice(config, mode, "error");
  }

  let tokens;
  try {
    tokens = await exchangeCodeForTokens({
      config,
      tokenEndpoint: discovery.tokenEndpoint,
      code,
      codeVerifier: stored.codeVerifier,
    });
  } catch {
    return redirectNotice(config, mode, "error");
  }

  let claims;
  try {
    claims = await verifyIdTokenWithJwks(tokens.idToken, {
      config,
      jwksUri: discovery.jwksUri,
      nonce: stored.nonce,
    });
  } catch {
    return redirectNotice(config, mode, "error");
  }

  const allowed = await checkAllowedGroup(claims, config.allowedGroup, {
    userinfoEndpoint: discovery.userinfoEndpoint,
    accessToken: tokens.accessToken,
  });
  if (!allowed) return redirectNotice(config, mode, "forbidden");

  if (stored.mode === "link") {
    const user = await getCurrentUser();
    if (!user || user.id !== stored.userId) {
      return redirectTo(config, appendQuery(LOGIN_TARGET, "oidc", "expired"));
    }
    const email = typeof claims.email === "string" ? claims.email : null;
    let outcome: "linked" | "already_linked";
    try {
      outcome = db.transaction((tx) => {
        const [existing] = tx
          .select()
          .from(oidcIdentities)
          .where(and(eq(oidcIdentities.issuer, config.issuer), eq(oidcIdentities.subject, claims.sub)))
          .limit(1)
          .all();
        if (existing && existing.userId !== user.id) return "already_linked" as const;

        tx.delete(oidcIdentities)
          .where(
            and(
              eq(oidcIdentities.userId, user.id),
              eq(oidcIdentities.issuer, config.issuer),
              ne(oidcIdentities.subject, claims.sub),
            ),
          )
          .run();
        if (existing) {
          tx.update(oidcIdentities)
            .set({ email, linkedAt: sql`(datetime('now'))` })
            .where(and(eq(oidcIdentities.issuer, config.issuer), eq(oidcIdentities.subject, claims.sub)))
            .run();
        } else {
          tx.insert(oidcIdentities)
            .values({
              issuer: config.issuer,
              subject: claims.sub,
              userId: user.id,
              email,
            })
            .run();
        }
        return "linked" as const;
      });
    } catch {
      return redirectNotice(config, mode, "error");
    }
    if (outcome === "already_linked") return redirectNotice(config, mode, "already_linked");
    return redirectNotice(config, mode, "linked");
  }

  // Login: only an already-linked subject may sign in. Never auto-link by email.
  const [identity] = await db
    .select()
    .from(oidcIdentities)
    .where(and(eq(oidcIdentities.issuer, config.issuer), eq(oidcIdentities.subject, claims.sub)))
    .limit(1);
  if (!identity) return redirectNotice(config, mode, "unlinked");

  await createSession(identity.userId, { remember: true });
  return redirectTo(config, safeNextPath(stored.redirectTo));
}
