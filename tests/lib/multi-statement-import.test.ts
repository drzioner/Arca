// Several statements at once, against a real temporary database: the batch review
// counts a deferred purchase repeated in two monthly statements once (as already
// recorded in the newer file), the confirm imports oldest first even when the files
// arrive in any order, a failing file is reported without stopping the others, and
// each card statement keeps its summary under its own cut date.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";

const decFixture = fs.readFileSync("tests/fixtures/statement-shared-dec.txt", "utf8");
const janFixture = fs.readFileSync("tests/fixtures/statement-shared-jan.txt", "utf8");

const ids: Record<string, number> = {};

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const [card] = await db
    .insert(s.banks)
    .values({ accountNumber: "CC-MULTI-4321", displayName: "Tarjeta Varios", cardType: "creditcard" })
    .returning();
  ids.card = card.id;
  const [savings] = await db
    .insert(s.banks)
    .values({ accountNumber: "10550077889", displayName: "Cuenta Ahorros Multi", cardType: "savings" })
    .returning();
  ids.savings = savings.id;
});

afterAll(() => removeTestDb());

describe("multi-statement import", () => {
  it("previews carry row hashes and count the shared deferred purchase once, oldest file first", async () => {
    const { buildStatementPreview } = await import("@/lib/statement-preview");
    const { reconcileBatchPreviews } = await import("@/lib/statement-batch");

    const dec = (await buildStatementPreview(decFixture, null))!;
    const jan = (await buildStatementPreview(janFixture, null))!;
    expect(dec.rows.every((row) => typeof row.hash === "string" && row.hash.length > 0)).toBe(true);
    expect(dec.cutDate).toBe("2026-12-04");
    expect(jan.cutDate).toBe("2027-01-04");

    const sharedDec = dec.rows.find((row) => row.name === "LIBRERIA NORTE")!;
    const sharedJan = jan.rows.find((row) => row.name === "LIBRERIA NORTE")!;
    expect(sharedJan.hash).toBe(sharedDec.hash);

    // Selected in the "wrong" order: reconciliation still walks them oldest first.
    const counts = reconcileBatchPreviews([
      { key: "jan", preview: jan },
      { key: "dec", preview: dec },
    ]);
    expect(counts.get("dec")).toMatchObject({ newCount: 3, matchedCount: 0, repeatedCount: 0 });
    expect(counts.get("jan")).toMatchObject({ newCount: 2, matchedCount: 1, repeatedCount: 1 });
  });

  it("confirms oldest first, writes the shared purchase once, reports a failing file and stores a summary per cut date", async () => {
    const { buildStatementPreview } = await import("@/lib/statement-preview");
    const { importStatementBatch } = await import("@/lib/statement-batch-import");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");

    const dec = (await buildStatementPreview(decFixture, ids.card))!;
    const jan = (await buildStatementPreview(janFixture, ids.card))!;
    expect(dec.matching).toBe("done");
    expect(jan.matching).toBe("done");
    expect(dec.newCount).toBe(3);
    expect(jan.newCount).toBe(3);

    // Newest first in the request, plus one expired upload: the server sorts by cut date
    // and reports the expired file without stopping the valid ones.
    const outcomes = await importStatementBatch([
      { rawId: jan.rawId, bankId: ids.card },
      { rawId: "missing-upload", bankId: ids.card },
      { rawId: dec.rawId, bankId: ids.card },
    ]);
    const byRaw = new Map(outcomes.map((outcome) => [outcome.rawId, outcome]));
    expect(byRaw.get("missing-upload")).toMatchObject({ ok: false, error: "expired" });
    const decOutcome = byRaw.get(dec.rawId);
    const janOutcome = byRaw.get(jan.rawId);
    expect(decOutcome).toMatchObject({ ok: true, result: { imported: 3, total: 3 } });
    expect(janOutcome).toMatchObject({ ok: true, result: { imported: 2, total: 3 } });
    // Oldest first: the December file is processed before January's.
    expect(outcomes.map((outcome) => outcome.rawId)).toEqual([dec.rawId, jan.rawId, "missing-upload"]);

    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, "CC-MULTI-4321"));
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.description === "LIBRERIA NORTE")).toHaveLength(1);

    const summaries = await db.select().from(s.cardStatements).where(eq(s.cardStatements.bankId, ids.card));
    expect(summaries.map((row) => row.cutDate).sort()).toEqual(["2026-12-04", "2027-01-04"]);
    expect(summaries.find((row) => row.cutDate === "2026-12-04")?.totalPayment).toBe(4529910);
    expect(summaries.find((row) => row.cutDate === "2027-01-04")?.totalPayment).toBe(4100000);
  });

  it("confirming the same batch again writes nothing new", async () => {
    const { buildStatementPreview } = await import("@/lib/statement-preview");
    const { importStatementBatch } = await import("@/lib/statement-batch-import");
    const dec = (await buildStatementPreview(decFixture, ids.card))!;
    const jan = (await buildStatementPreview(janFixture, ids.card))!;
    const outcomes = await importStatementBatch([
      { rawId: dec.rawId, bankId: ids.card },
      { rawId: jan.rawId, bankId: ids.card },
    ]);
    expect(outcomes.every((outcome) => outcome.ok && outcome.result.imported === 0)).toBe(true);
  });

  it("includes a savings statement PDF in the batch review and imports it once", async () => {
    const pdfText = fs.readFileSync("tests/fixtures/bancolombia-savings-pdf.txt", "utf8");
    const { parseSavingsStatementPdf } = await import("@/lib/savings-statement");
    const { buildSavingsStatementPreview } = await import("@/lib/statement-preview");
    const { reconcileBatchPreviews } = await import("@/lib/statement-batch");
    const { importStatementBatch } = await import("@/lib/statement-batch-import");
    const statement = parseSavingsStatementPdf(pdfText)!;
    const preview = await buildSavingsStatementPreview(statement, ids.savings);
    expect(preview).toMatchObject({
      savingsStatement: true,
      accountNumber: "10550077889",
      matching: "done",
      total: 12,
      newCount: 12,
    });
    const counts = reconcileBatchPreviews([{ key: "savings", preview }]);
    expect(counts.get("savings")).toMatchObject({ newCount: 12, matchedCount: 0, repeatedCount: 0 });
    const outcomes = await importStatementBatch([{ rawId: preview.rawId, bankId: ids.savings }]);
    expect(outcomes[0]).toMatchObject({ ok: true, result: { imported: 12, total: 12 } });
    const again = await buildSavingsStatementPreview(statement, ids.savings);
    expect(again).toMatchObject({ newCount: 0, matchedCount: 12 });
  });
});
