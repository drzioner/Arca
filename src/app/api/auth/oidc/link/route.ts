import { NextResponse } from "next/server";
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { oidcIdentities, oidcStates } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import {
  OIDC_BIND_COOKIE,
  buildAuthorizationUrl,
  discoverOidc,
  generatePkcePair,
  generateRandomToken,
  getOidcConfig,
  oidcBindCookieOptions,
  oidcStateExpiry,
  sha256Hex,
} from "@/lib/oidc";

/** Starts linking the signed-in account with OIDC. POST only (not a GET link). */
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const config = getOidcConfig();
  if (!config) return NextResponse.json({ error: "OIDC not configured" }, { status: 404 });

  let discovery;
  try {
    discovery = await discoverOidc(config);
  } catch {
    return NextResponse.json({ error: "OIDC discovery failed" }, { status: 502 });
  }

  const { verifier, challenge } = generatePkcePair();
  const state = generateRandomToken();
  const nonce = generateRandomToken();
  const bindToken = generateRandomToken();
  const bindHash = sha256Hex(bindToken);

  await db.delete(oidcStates).where(lt(oidcStates.expiresAt, sql`datetime('now')`));
  await db.insert(oidcStates).values({
    state,
    mode: "link",
    userId: user.id,
    codeVerifier: verifier,
    nonce,
    bindHash,
    redirectTo: "/settings?panel=security",
    expiresAt: oidcStateExpiry(),
  });

  const url = buildAuthorizationUrl(config, discovery, { state, nonce, codeChallenge: challenge });
  const response = NextResponse.json({ url });
  response.cookies.set(OIDC_BIND_COOKIE, bindToken, oidcBindCookieOptions());
  return response;
}

/** Unlinks the signed-in account from OIDC; the local password stays intact. */
export async function DELETE() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const config = getOidcConfig();
  if (!config) return NextResponse.json({ error: "OIDC not configured" }, { status: 404 });

  await db
    .delete(oidcIdentities)
    .where(and(eq(oidcIdentities.userId, user.id), eq(oidcIdentities.issuer, config.issuer)));
  return NextResponse.json({ ok: true });
}
