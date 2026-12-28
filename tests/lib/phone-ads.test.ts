// What may be asked to the AI service and what is stored, with the service mocked and
// every notification made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const ai = vi.hoisted(() => ({ on: true, asked: [] as string[] }));
vi.mock("@/lib/ai-provider", () => ({
  getAiSettings: async () => ({ provider: "opencode" }),
  keepsNothing: () => true,
  isAiFeatureOn: async () => ai.on,
  generateJson: async (prompt: { user: string }) => {
    ai.asked.push(prompt.user);
    const items = JSON.parse(prompt.user) as { id: number }[];
    return { ok: true, value: { results: items.map(({ id }) => ({ id, ad: true })) } };
  },
}));

const { migrateTestDb, removeTestDb } = await import("../helpers/test-db");

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());
beforeEach(async () => {
  ai.on = true;
  ai.asked.length = 0;
  const { db } = await import("@/db");
  for (const table of ["captured_notifications", "capture_devices", "users"]) await db.run(sql.raw(`DELETE FROM ${table}`));
  await db.run(sql`INSERT INTO users (id, email, name, password_hash) VALUES (1, 'one@example.test', 'One', 'x')`);
});

const item = (app: string, text: string) => ({ app: `com.example.${app.toLowerCase()}`, appLabel: app, title: app, text, postedAt: 1_800_000_000_000 });

async function setUp() {
  const { pairDevice, saveCaptures, deviceForToken } = await import("@/lib/phone-capture");
  const device = (await deviceForToken(await pairDevice(1)))!;
  await saveCaptures(device, [
    item("DiDi", "Antojo de postres a un toque, 2 para ti"),
    item("DiDi", "Tu viaje terminó, total 12000"),
    item("Banco", "Un beneficio te espera"),
    item("Uber", "Descuento del 30% OFF"),
  ]);
  return device;
}

describe("labelPhoneAds", () => {
  it("asks only about what the rules cannot place, without digits, and hides what it calls advertising", async () => {
    const device = await setUp();
    const { labelPhoneAds } = await import("@/lib/phone-ads");
    const { phoneState } = await import("@/lib/phone-capture");
    await labelPhoneAds(device);
    expect(ai.asked).toHaveLength(1);
    expect((JSON.parse(ai.asked[0]) as { text: string }[]).map((i) => i.text)).toEqual(["Antojo de postres a un toque, # para ti"]);
    const state = await phoneState(1);
    expect(state.captures.filter((c) => c.promo).map((c) => c.appLabel).sort()).toEqual(["DiDi", "Uber"]);
    await labelPhoneAds(device);
    expect(ai.asked).toHaveLength(1);
  });

  it("asks nothing while the switch is off", async () => {
    const device = await setUp();
    ai.on = false;
    const { labelPhoneAds } = await import("@/lib/phone-ads");
    await labelPhoneAds(device);
    expect(ai.asked).toEqual([]);
  });
});
