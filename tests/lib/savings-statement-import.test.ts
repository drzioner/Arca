// The savings statement flow against a real temporary database: preview matching
// (matched / new / recorded-but-not-in-statement), count-aware duplicate rows,
// transfer semantics for own-account movements (respecting the household's account
// names), the 4x1000 category, savings interest as income, and an idempotent re-import.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import { migrateTestDb, clearFixtures, removeTestDb } from "../helpers/test-db";
import { parseSavingsStatementFromXlsx } from "@/lib/savings-statement";

const fixture = fs.readFileSync("tests/fixtures/bancolombia-savings.xlsx");
const statement = () => parseSavingsStatementFromXlsx(new Uint8Array(fixture))!;

const ids: Record<string, number> = {};

beforeAll(async () => {
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");

  const category = async (name: string, group: string, configKey: string | null = null) => {
    const [row] = await db.insert(s.categories).values({ name, group, budgetType: "nodig", configKey }).returning();
    return row.id;
  };
  ids.interestIncome = await category("Intereses ganados", "income");
  ids.tax = await category("Impuesto 4x1000", "", "4x1000 tax");
  ids.groceries = await category("Mercado", "");

  const [savings] = await db
    .insert(s.banks)
    .values({ accountNumber: "10550077889", displayName: "Cuenta Ahorros Ejemplo", cardType: "savings" })
    .returning();
  ids.savings = savings.id;

  await db.insert(s.banks).values({
    accountNumber: "NEQUI-INVENTADA-1",
    displayName: "Billetera Móvil",
    matchNames: JSON.stringify(["NEQUI"]),
    cardType: "debitcard",
  });
  await db.insert(s.banks).values({
    accountNumber: "CC-FAMILIAR-4321",
    displayName: "Tarjeta Familiar",
    cardType: "creditcard",
  });

  const alert = (date: string, description: string, amount: number, direction: "expense" | "income", categoryId: number | null = null) =>
    db.insert(s.transactions).values({
      date, direction, type: direction === "income" ? "inkomen" : "variabel", amount, description,
      source: "bank", account: "10550077889", categoryId, manuallyCategorized: categoryId != null,
    });

  // Alerts for rows already recorded on the savings account:
  ids.interestAlert = (await alert("2025-12-05", "ABONO INTERESES AHORROS", 18450.25, "income")).lastInsertRowid as number;
  ids.marketAlert = (await alert("2025-12-16", "PAGO SUPERMERCADO CENTRAL SUC", 120500.5, "expense", ids.groceries)).lastInsertRowid as number;
  // One of the two equal panaderia charges already recorded; the second stays new.
  ids.panaderiaAlert = (await alert("2026-01-10", "PAGO PANADERIA BARRIO", 60000, "expense")).lastInsertRowid as number;
  // Recorded on the account in the period but not in the statement.
  ids.manual = (await alert("2025-12-18", "AJUSTE A MANO", 50000, "expense", ids.groceries)).lastInsertRowid as number;
});

afterAll(() => removeTestDb());

describe("savings statement flow", () => {
  it("preview without an account suggests the account matching the statement number", async () => {
    const { buildSavingsStatementPreview } = await import("@/lib/statement-preview");
    const parsed = statement();
    const preview = await buildSavingsStatementPreview(parsed, null);
    expect(preview).toMatchObject({
      savingsStatement: true,
      accountNumber: "10550077889",
      matching: "pending",
      total: 12,
      newCount: 12,
      matchedCount: 0,
    });
    expect(preview.warnings).toEqual([]);
    expect(preview.suggestedBankId).toBe(ids.savings);
  });

  it("matches already-recorded alerts one-to-one and count-aware, and shows what is outside the statement", async () => {
    const { buildSavingsStatementPreview, buildStatementPreviewForRawId } = await import("@/lib/statement-preview");
    const first = await buildSavingsStatementPreview(statement(), null);
    const preview = await buildStatementPreviewForRawId(first.rawId, ids.savings);
    expect(preview!.matching).toBe("done");
    expect(preview!.matchedCount).toBe(3);
    expect(preview!.newCount).toBe(9);

    const matched = preview!.rows.filter((r) => r.status === "matched");
    expect(matched.map((r) => r.matchedId).sort((a, b) => a! - b!)).toEqual(
      [ids.interestAlert, ids.marketAlert, ids.panaderiaAlert].sort((a, b) => a - b),
    );
    const panaderia = preview!.rows.filter((r) => r.name === "PAGO PANADERIA BARRIO");
    expect(panaderia.map((r) => r.status).sort()).toEqual(["matched", "new"]);
    expect(preview!.otherRecorded.map((r) => r.id)).toEqual([ids.manual]);
  });

  it("marks own-account movements as transfers using the household's account names", async () => {
    const { buildSavingsStatementPreview } = await import("@/lib/statement-preview");
    const preview = await buildSavingsStatementPreview(statement(), ids.savings);
    const kindOf = (name: string) => preview.rows.find((r) => r.name === name)?.kind;
    expect(kindOf("TRANSFERENCIA A NEQUI")).toBe("transfer");
    expect(kindOf("TRANSFERENCIA DESDE NEQUI")).toBe("transfer");
    expect(kindOf("PAGO TARJETA FAMILIAR")).toBe("transfer");
    expect(kindOf("PAGO SUPERMERCADO CENTRAL")).toBe("movement");
    expect(kindOf("IMPTO GOBIERNO 4x1000")).toBe("tax");
    expect(kindOf("ABONO INTERESES AHORROS")).toBe("interest");
  });

  it("confirm writes only the new rows, with transfer, 4x1000 and income-interest semantics", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const result = await importSavingsStatement(statement(), ids.savings);
    expect(result).toMatchObject({ imported: 9, skipped: 0, total: 12 });

    const { db } = await import("@/db");
    const { transactions, appSettings } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const rows = await db.select().from(transactions).where(eq(transactions.account, "10550077889"));

    // Own-account transfers are excluded from spending/income and have no category/merchant.
    const toNequi = rows.find((r) => r.description === "TRANSFERENCIA A NEQUI")!;
    expect(toNequi).toMatchObject({ isManualTransfer: true, categoryId: null, merchantId: null, amount: 300000, direction: "expense" });
    const fromNequi = rows.find((r) => r.description === "TRANSFERENCIA DESDE NEQUI")!;
    expect(fromNequi).toMatchObject({ isManualTransfer: true, categoryId: null, merchantId: null, amount: 500000, direction: "income" });
    const cardPayment = rows.find((r) => r.description === "PAGO TARJETA FAMILIAR")!;
    expect(cardPayment).toMatchObject({
      isManualTransfer: true,
      transferType: "credit_card_payment",
      categoryId: null,
      merchantId: null,
      amount: 450000,
    });

    // 4x1000 goes to its own category, never a merchant.
    const taxes = rows.filter((r) => r.description === "IMPTO GOBIERNO 4x1000" && r.source === "csv_import");
    expect(taxes).toHaveLength(2);
    expect(taxes.every((r) => r.categoryId === ids.tax && r.merchantId === null)).toBe(true);

    // Savings interest is income, in the income category, with no merchant.
    const newInterest = rows.find((r) => r.description === "ABONO INTERESES AHORROS" && r.source === "csv_import")!;
    expect(newInterest).toMatchObject({ direction: "income", amount: 12345.67, categoryId: ids.interestIncome, merchantId: null });

    // The bank-reported balance after the movement is kept on the row.
    expect(toNequi.reportedBalance).toBe(2213650.25);

    // Matched alerts were never touched; the duplicate row inserted once.
    const market = await db.select().from(transactions).where(eq(transactions.id, ids.marketAlert));
    expect(market[0]).toMatchObject({ description: "PAGO SUPERMERCADO CENTRAL SUC", categoryId: ids.groceries });
    const panaderia = rows.filter((r) => r.description === "PAGO PANADERIA BARRIO");
    expect(panaderia).toHaveLength(2);
    expect(panaderia.filter((r) => r.source === "csv_import")).toHaveLength(1);
    const manual = await db.select().from(transactions).where(eq(transactions.id, ids.manual));
    expect(manual[0]).toMatchObject({ description: "AJUSTE A MANO" });

    const remembered = await db.select().from(appSettings).where(eq(appSettings.key, "savings_statement_account:10550077889"));
    expect(remembered[0]?.value).toBe(String(ids.savings));
  });

  it("does not treat a Nequi transfer as an own transfer when no own account matches it", async () => {
    // A fresh temp check via classify is covered by the names rule; here we remove the
    // match name from the Nequi account and confirm a plain movement stays an expense.
    const { db } = await import("@/db");
    const { banks } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db.update(banks).set({ matchNames: null, displayName: "Billetera Móvil" }).where(eq(banks.accountNumber, "NEQUI-INVENTADA-1"));
    const { classifyStatement } = await import("@/lib/statement-preview");
    const classification = await classifyStatement(statement(), ids.savings);
    const row = statement().rows.findIndex((r) => r.name === "TRANSFERENCIA A NEQUI");
    expect(classification.rowsMeta[row].kind).toBe("movement");
    // Restore for any later test.
    await db.update(banks).set({ matchNames: JSON.stringify(["NEQUI"]) }).where(eq(banks.accountNumber, "NEQUI-INVENTADA-1"));
  });

  it("re-importing the same statement writes nothing", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const result = await importSavingsStatement(statement(), ids.savings);
    expect(result).toMatchObject({ imported: 0, skipped: 0, total: 12 });
  });

  it("reads the same period from the PDF as repeats of the XLSX", async () => {
    const { parseSavingsStatementPdf } = await import("@/lib/savings-statement");
    const { buildSavingsStatementPreview } = await import("@/lib/statement-preview");
    const pdfText = fs.readFileSync("tests/fixtures/bancolombia-savings-pdf.txt", "utf8");
    const pdf = parseSavingsStatementPdf(pdfText)!;
    const preview = await buildSavingsStatementPreview(pdf, ids.savings);
    expect(preview).toMatchObject({ savingsStatement: true, total: 12, newCount: 0, matchedCount: 12 });
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const result = await importSavingsStatement(pdf, ids.savings);
    expect(result).toMatchObject({ imported: 0, total: 12 });
  });
});
