// The card statement flow against a real temporary database: preview classification
// (matched / new / recorded-but-not-in-statement), the confirm writing ONLY the new
// rows, transfer semantics for the card's payment, sensible categories for interest
// and fees, the statement's notes, and a re-import that writes nothing again.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";

const fixture = fs.readFileSync("tests/fixtures/bancolombia-statement.txt", "utf8");

const ids: Record<string, number> = {};

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");

  const category = async (name: string) => {
    const [row] = await db.insert(s.categories).values({ name, group: "variable", budgetType: "nodig" }).returning();
    return row.id;
  };
  ids.intereses = await category("Intereses de tarjeta");
  ids.comisiones = await category("Comisiones bancarias");
  ids.avances = await category("Avances de efectivo");
  ids.manual = await category("Ajustes manuales");

  const [card] = await db
    .insert(s.banks)
    .values({ accountNumber: "CC-STATEMENT-4321", displayName: "Tarjeta Andina", cardType: "creditcard" })
    .returning();
  ids.card = card.id;

  const alert = (date: string, description: string, amount: number, direction: "expense" | "income", categoryId: number | null = null) =>
    db.insert(s.transactions).values({
      date, direction, type: direction === "income" ? "inkomen" : "variabel", amount, description,
      source: "bank", account: "CC-STATEMENT-4321", categoryId, manuallyCategorized: categoryId != null,
    });

  // Bank email alerts for the same account (source "bank"), merchant text different
  // from the statement's wording:
  ids.tienda = (await alert("2026-12-15", "TIENDA ANDINA CUPON 88", 189000, "expense", ids.manual)).lastInsertRowid as number;
  ids.comercio1 = (await alert("2026-12-08", "COMERCIO EJEMPLO BARRIO", 12000, "expense")).lastInsertRowid as number;
  // Four days off: too far for the second equal purchase to claim it.
  ids.comercio2 = (await alert("2026-12-04", "COMERCIO EJEMPLO NORTE", 12000, "expense")).lastInsertRowid as number;
  ids.abono = (await alert("2026-12-10", "PAGO BANCOLOMBIA", 2900000, "income")).lastInsertRowid as number;
  ids.libreria = (await alert("2026-12-14", "LIBRERIA NORTE S.A.S", 45300, "expense")).lastInsertRowid as number;
  // Recorded but not in the statement at all.
  ids.other = (await alert("2026-12-01", "AJUSTE A MANO", 60000, "expense", ids.manual)).lastInsertRowid as number;
});

afterAll(() => removeTestDb());

describe("card statement flow", () => {
  it("the preview without an account shows every row as new and suggests the only credit card", async () => {
    const { buildStatementPreview } = await import("@/lib/statement-preview");
    const preview = await buildStatementPreview(fixture, null);
    expect(preview).toMatchObject({
      cardStatement: true,
      cardDigits: "4321",
      matching: "pending",
      total: 27,
      newCount: 27,
      matchedCount: 0,
    });
    expect(preview!.suggestedBankId).toBe(ids.card);
    expect(preview!.accounts.some((a) => a.id === ids.card && a.cardType === "creditcard")).toBe(true);
  });

  it("matching against the account is one-to-one and count-aware", async () => {
    const { buildStatementPreview, buildStatementPreviewForRawId } = await import("@/lib/statement-preview");
    const first = await buildStatementPreview(fixture, null);
    const preview = await buildStatementPreviewForRawId(first!.rawId, ids.card);
    expect(preview!.matching).toBe("done");
    expect(preview!.matchedCount).toBe(4);
    expect(preview!.newCount).toBe(23);

    const matched = preview!.rows.filter((r) => r.status === "matched");
    // The first equal purchase matched its alert; the second had none within two
    // days, so it stays new and the far-off alert shows up as "not in the statement".
    const comercio = matched.filter((r) => r.name === "COMERCIO SIN AUTORIZACION");
    expect(comercio).toHaveLength(1);
    expect(comercio[0].matchedId).toBe(ids.comercio1);
    // The payment matched the recorded income alert, with its date shown.
    const abono = matched.find((r) => r.kind === "payment" && r.amount === 2900000)!;
    expect(abono.matchedId).toBe(ids.abono);
    expect(abono.matchedDate).toBe("2026-12-10");

    // Recorded on the account in the period, but not in the statement: the hand-typed
    // adjustment and the alert the second equal purchase couldn't reach (4 days off).
    expect(preview!.otherRecorded).toHaveLength(2);
    expect(preview!.otherRecorded.map((r) => r.id).sort()).toEqual([ids.comercio2, ids.other].sort());
  });

  it("the confirm writes only the new rows, keeps payments as transfers and fills the notes", async () => {
    const { importCardStatement } = await import("@/lib/card-statement-import");
    const result = await importCardStatement(fixture, ids.card);
    expect(result).toMatchObject({ imported: 23, skipped: 0, total: 27 });

    const { db } = await import("@/db");
    const { transactions, appSettings } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const rows = await db.select().from(transactions).where(eq(transactions.account, "CC-STATEMENT-4321"));
    const byName = new Map(rows.map((r) => [r.description, r]));

    // The card's payment that was NOT already recorded (the other abono of the month):
    // a transfer, never income or spending.
    const payment = rows.find((r) => r.description === "ABONO SUCURSAL VIRTUAL" && r.amount === 1000000)!;
    expect(payment).toMatchObject({ isManualTransfer: true, transferType: "credit_card_payment", categoryId: null, merchantId: null });

    // Interest became its own movements, categorised from the user's own categories.
    const mora = byName.get("Intereses de mora")!;
    expect(mora).toMatchObject({ amount: 9900, categoryId: ids.intereses, merchantId: null });
    expect(byName.get("Intereses corrientes")!).toMatchObject({ amount: 210450, categoryId: ids.intereses });
    // Fees: no merchant, a sensible category when nothing else chose one.
    expect(byName.get("CUOTA DE MANEJO")).toMatchObject({ categoryId: ids.comisiones, merchantId: null });
    const advance = rows.find((r) => r.description === "AVANCE SUCURSAL VIRTUAL" && r.amount === 1500000)!;
    // The principal of an advance is borrowed, not spent — even with a category by that name.
    expect(advance).toMatchObject({ isManualTransfer: true, transferType: "cash_advance", categoryId: null, merchantId: null });
    expect(byName.get("COMISION AVANCE SUCURSA")).toMatchObject({ isManualTransfer: false, categoryId: ids.comisiones });
    // An alert that only said "PAGO BANCOLOMBIA" is a card payment too.
    expect(rows.find((r) => r.id === ids.abono)).toMatchObject({ isManualTransfer: true, transferType: "credit_card_payment" });
    // Instalment and rates kept verbatim on the row's notes.
    expect(advance.notes).toBe("Cuota 1/24 · Interés 2,1234 % mensual · 30,4567 % anual");

    // The matched alerts were never touched: same category, nothing rewritten.
    const tienda = await db.select().from(transactions).where(eq(transactions.id, ids.tienda));
    expect(tienda[0]).toMatchObject({ description: "TIENDA ANDINA CUPON 88", categoryId: ids.manual });
    const other = await db.select().from(transactions).where(eq(transactions.id, ids.other));
    expect(other[0]).toMatchObject({ description: "AJUSTE A MANO", categoryId: ids.manual });

    // The first equal purchase matched its alert; the second had none within two
    // days, so it stays new and gets inserted — one row per purchase, count-aware.
    expect(rows.filter((r) => r.description === "COMERCIO SIN AUTORIZACION")).toHaveLength(1);

    // The account is remembered for the card, so next month starts there.
    const remembered = await db.select().from(appSettings).where(eq(appSettings.key, "card_statement_account:4321"));
    expect(remembered[0]?.value).toBe(String(ids.card));
  });

  it("re-confirming the same statement writes nothing", async () => {
    const { importCardStatement } = await import("@/lib/card-statement-import");
    const result = await importCardStatement(fixture, ids.card);
    expect(result).toMatchObject({ imported: 0, skipped: 0 });
  });
});
