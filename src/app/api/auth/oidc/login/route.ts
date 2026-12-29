import { NextResponse, type NextRequest } from "next/server";
import { lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { oidcStates } from "@/db/schema";
import { safeNextPath } from "@/lib/safe-redirect";
import {
  OIDC_BIND_COOKIE,
  buildAuthorizationUrl,
  buildRedirectUrl,
  discoverOidc,
  generatePkcePair,
  generateRandomToken,
  getOidcConfig,
  oidcBindCookieOptions,
  oidcStateExpiry,
  sha256Hex,
} from "@/lib/oidc";

/** Starts an OIDC sign-in: binds state to this browser and redirects to the provider. */
export async function GET(request: NextRequest) {
  const config = getOidcConfig();
  if (!config) return NextResponse.json({ error: "OIDC not configured" }, { status: 404 });

  const next = safeNextPath(request.nextUrl.searchParams.get("next"));
  let discovery;
  try {
    discovery = await discoverOidc(config);
  } catch {
    return NextResponse.redirect(buildRedirectUrl(config, "/login?oidc=error"), 302);
  }

  const { verifier, challenge } = generatePkcePair();
  const state = generateRandomToken();
  const nonce = generateRandomToken();
  const bindToken = generateRandomToken();
  const bindHash = sha256Hex(bindToken);

  await db.delete(oidcStates).where(lt(oidcStates.expiresAt, sql`datetime('now')`));
  await db.insert(oidcStates).values({
    state,
    mode: "login",
    userId: null,
    codeVerifier: verifier,
    nonce,
    bindHash,
    redirectTo: next,
    expiresAt: oidcStateExpiry(),
  });

  const authorizationUrl = buildAuthorizationUrl(config, discovery, {
    state,
    nonce,
    codeChallenge: challenge,
  });
  const response = NextResponse.redirect(authorizationUrl, 302);
  response.cookies.set(OIDC_BIND_COOKIE, bindToken, oidcBindCookieOptions());
  return response;
}
