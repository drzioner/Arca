import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { oidcIdentities } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { getOidcConfig } from "@/lib/oidc";

/** Whether OIDC is configured, and whether this signed-in account is linked. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const config = getOidcConfig();
  const identity = config
    ? (
        await db
          .select()
          .from(oidcIdentities)
          .where(and(eq(oidcIdentities.userId, user.id), eq(oidcIdentities.issuer, config.issuer)))
          .limit(1)
      )[0]
    : undefined;

  return NextResponse.json(
    {
      enabled: Boolean(config),
      displayName: config?.displayName ?? "Pocket ID",
      linked: Boolean(identity),
      linkedEmail: identity?.email ?? null,
      linkedAt: identity?.linkedAt ?? null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
