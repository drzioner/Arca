import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("@/lib/auth", () => ({
  requireAuth: async () => null,
  getCurrentUser: async () => ({ id: 2, isAdmin: false }),
}));

beforeAll(migrateTestDb);
afterAll(removeTestDb);

afterEach(async () => {
  const { db } = await import("@/db");
  const { appSettings } = await import("@/db/schema");
  await db.delete(appSettings);
});

describe("/api/settings AI privacy", () => {
  it("hides every ai_* setting from GET while returning ordinary settings", async () => {
    const { db } = await import("@/db");
    const { appSettings } = await import("@/db/schema");
    await db.insert(appSettings).values([
      { key: "default_currency", value: "EUR" },
      { key: "ai_enabled", value: "1" },
      { key: "ai_provider", value: "opencode" },
      { key: "ai_gemini_key", value: "AIza-secret" },
      { key: "ai_local_api_key", value: "sk-local-secret" },
      { key: "ai_opencode_api_key", value: "sk-oc-secret" },
      { key: "ai_opencode_session_id", value: "ses_arca_secret123" },
      { key: "ai_feature_categories", value: "1" },
      { key: "ai_monthly_reviews", value: '{"v1|en|2026-11":{}}' },
    ]);

    const { GET } = await import("@/app/api/settings/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body.default_currency).toBe("EUR");
    for (const key of Object.keys(body)) {
      expect(key.startsWith("ai_"), `leaked key: ${key}`).toBe(false);
    }
    expect(JSON.stringify(body)).not.toContain("sk-oc-secret");
    expect(JSON.stringify(body)).not.toContain("ses_arca_secret123");
  });

  it("refuses POST writes for any ai_* setting from non-admins", async () => {
    const { db } = await import("@/db");
    const { appSettings } = await import("@/db/schema");
    const { POST } = await import("@/app/api/settings/route");

    const blockedKeys = [
      "ai_enabled",
      "ai_provider",
      "ai_opencode_api_key",
      "ai_opencode_session_id",
      "ai_feature_categories",
      "ai_feature_summary",
      "ai_monthly_reviews",
    ];
    for (const key of blockedKeys) {
      const req = new NextRequest("http://arca.test/api/settings", {
        method: "POST",
        body: JSON.stringify({ key, value: "tampered" }),
      });
      const res = await POST(req);
      expect(res.status, key).toBe(403);
    }

    const rows = await db.select().from(appSettings).where(eq(appSettings.key, "ai_provider"));
    expect(rows).toEqual([]);
  });
});
