import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { keptUntilDataChanges } from "@/lib/data-cache";

beforeAll(migrateTestDb);
afterAll(removeTestDb);

describe("keptUntilDataChanges", () => {
  it("computes once while nothing is written, and again after a write", async () => {
    let runs = 0;
    const read = () => keptUntilDataChanges("probe", async () => ({ run: ++runs }));
    const first = await read();
    first.run = 99;
    expect((await read()).run).toBe(1);
    await db.insert(appSettings).values({ key: "probe", value: "1" });
    expect((await read()).run).toBe(2);
  });
});
