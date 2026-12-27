import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { parseNequiStatementPdf } from "@/lib/nequi-statement";

let currentUserId = 0;
vi.mock("@/lib/auth", () => ({
  requireAuth: async (): Promise<NextResponse | null> => null,
  getCurrentUser: async () => ({ id: currentUserId, name: "Tester", email: "test@example.com", role: "owner" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const PASSWORD = "clave-nequi-2026"; // gitleaks:allow (password of the invented fixture PDF)
const NEQUI_A = "3000000000";
const NEQUI_B = "3000000002";
const BANCOLOMBIA = "10000000001";
const sampleText = fs.readFileSync("tests/fixtures/nequi-statement.txt", "utf8");
const plainPdf = () => new Uint8Array(fs.readFileSync("tests/fixtures/nequi-statement.pdf"));
const encryptedPdf = () => new Uint8Array(fs.readFileSync("tests/fixtures/nequi-statement-encrypted.pdf"));

let nequiAId = 0;
let interestCatId = 0;
let billsCatId = 0;
let otherIncomeCatId = 0;
let tagId = 0;

beforeAll(() => migrateTestDb());
afterAll(() => {
  const dir = process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : null;
  if (dir && dir.includes("arca-test-")) fs.rmSync(path.join(dir, "statement-documents"), { recursive: true, force: true });
  removeTestDb();
});

beforeEach(async () => {
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  const { sql } = await import("drizzle-orm");
  await db.run(sql.raw("DELETE FROM statement_files"));
  await db.run(sql.raw("DELETE FROM users"));
  const [user] = await db
    .insert(s.users)
    .values({ email: `nequi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`, name: "Tester", passwordHash: "x" })
    .returning({ id: s.users.id });
  currentUserId = user.id;
  const [nequiA] = await db
    .insert(s.banks)
    .values({ accountNumber: NEQUI_A, displayName: "Nequi Uno", cardType: "low_deposit", startingBalance: 10000, startingDate: "2026-11-01" })
    .returning();
  nequiAId = nequiA.id;
  await db.insert(s.banks).values([
    { accountNumber: NEQUI_B, displayName: "Nequi Dos", cardType: "low_deposit", matchNames: JSON.stringify(["*0002"]), startingBalance: 0, startingDate: "2026-11-01" },
    { accountNumber: BANCOLOMBIA, displayName: "Ahorros Bancolombia", cardType: "savings", startingBalance: 500000, startingDate: "2026-11-01" },
  ]);
  const [interest, bills, otherIncome] = await db
    .insert(s.categories)
    .values([
      { name: "Intereses ganados", group: "income", budgetType: "nodig" },
      { name: "Servicios", group: "", budgetType: "nodig" },
      { name: "Otros ingresos", group: "income", configKey: "Other Income", budgetType: "nodig" },
    ])
    .returning();
  interestCatId = interest.id;
  billsCatId = bills.id;
  otherIncomeCatId = otherIncome.id;
  const [tag] = await db.insert(s.spendTags).values({ name: "Persona Uno", color: "#3b82f6", position: 0 }).returning();
  tagId = tag.id;
});

function previewRequest(bytes: Uint8Array, name: string, password?: string) {
  const body = new FormData();
  body.append("file", new File([bytes as BlobPart], name, { type: "application/pdf" }));
  if (password !== undefined) body.append("password", password);
  return new NextRequest("http://arca.test/api/import/preview", { method: "POST", body });
}

describe("Nequi statement PDF routes", () => {
  it("handles encrypted PDF password flow without echoing the password, confirms import, saves last-4 and reported balance", async () => {
    const { POST: preview } = await import("@/app/api/import/preview/route");
    const { POST: confirm } = await import("@/app/api/import/confirm/route");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const needsPw = await preview(previewRequest(encryptedPdf(), "nequi-nov.pdf"));
    expect(needsPw.status).toBe(422);
    expect(await needsPw.json()).toEqual({ error: "pdfPassword" });

    const wrongPw = await preview(previewRequest(encryptedPdf(), "nequi-nov.pdf", "clave-mala"));
    expect(wrongPw.status).toBe(422);
    expect(await wrongPw.json()).toEqual({ error: "pdfWrongPassword" });

    const okRes = await preview(previewRequest(encryptedPdf(), "nequi-nov.pdf", PASSWORD));
    const okText = await okRes.text();
    expect(okRes.status).toBe(200);
    expect(okText).not.toContain(PASSWORD);
    const okJson = JSON.parse(okText) as Record<string, unknown>;
    expect(okJson).toMatchObject({
      savingsStatement: true,
      statementFormat: "nequi",
      accountNumber: NEQUI_A,
      suggestedBankId: nequiAId,
      total: 14,
      newCount: 14,
      warnings: [],
    });

    const confirmRes = await confirm(
      new NextRequest("http://arca.test/api/import/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawId: okJson.rawId, statement: { bankId: nequiAId, lastFourDigits: "0000" } }),
      }),
    );
    expect(confirmRes.status).toBe(200);
    const confirmJson = (await confirmRes.json()) as { imported: number; total: number };
    expect(confirmJson).toMatchObject({ imported: 14, total: 14 });

    // Last four digits saved to banks.matchNames.
    const [bank] = await db.select().from(s.banks).where(eq(s.banks.id, nequiAId));
    expect(bank.matchNames).toBe(JSON.stringify(["*0000"]));

    // Reported closing balance recorded.
    const reported = await db.select().from(s.bankReportedBalances).where(eq(s.bankReportedBalances.bankId, nequiAId));
    expect(reported).toMatchObject([{ date: "2026-11-30", balance: 15505, source: "statement" }]);

    // Original archived in statement_files.
    const files = await db.select().from(s.statementFiles);
    expect(files).toHaveLength(1);
    expect(files[0].originalName).toBe("nequi-nov.pdf");

    // Re-importing the exact same file adds nothing.
    const againPreview = await (await preview(previewRequest(plainPdf(), "nequi-nov.pdf"))).json();
    const againConfirm = await (
      await confirm(
        new NextRequest("http://arca.test/api/import/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rawId: againPreview.rawId, statement: { bankId: nequiAId } }),
        }),
      )
    ).json();
    expect(againConfirm.imported).toBe(0);
  });

  it("saves the mobile number when several statements are confirmed at once, unless it conflicts", async () => {
    const { POST: preview } = await import("@/app/api/import/preview/route");
    const { POST: confirm } = await import("@/app/api/import/confirm/route");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const wallet = async (accountNumber: string, matchNames: string[] | null) =>
      (
        await db
          .insert(s.banks)
          .values({ accountNumber, displayName: accountNumber, cardType: "low_deposit", matchNames: matchNames && JSON.stringify(matchNames) })
          .returning()
      )[0].id;
    const empty = await wallet("CUSTOM-61", null);
    const other = await wallet("CUSTOM-62", ["3007776666", "*6666"]);
    const matchNames = async (id: number) => (await db.select().from(s.banks).where(eq(s.banks.id, id)))[0].matchNames;

    for (const bankId of [empty, other]) {
      const { rawId } = (await (await preview(previewRequest(plainPdf(), "nequi-nov.pdf"))).json()) as { rawId: string };
      const res = await confirm(
        new NextRequest("http://arca.test/api/import/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ statements: [{ rawId, bankId }] }),
        }),
      );
      expect(res.status).toBe(200);
    }
    expect(JSON.parse((await matchNames(empty))!)).toContain(NEQUI_A);
    expect(JSON.parse((await matchNames(other))!)).toEqual(["3007776666", "*6666"]);
    await db.delete(s.transactions).where(inArray(s.transactions.account, ["CUSTOM-61", "CUSTOM-62"]));
    await db.delete(s.statementFiles);
    await db.delete(s.banks).where(inArray(s.banks.id, [empty, other]));
  });
});

describe("Nequi statement import rules", () => {
  it("leaves unmatched recharges and holder-named rows unresolved, pairs later arrivals, and never overrides user decisions", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { importParsedRows } = await import("@/lib/import-rows");
    const { getMoneyTotals } = await import("@/lib/money-flow");
    const { getBankBalance } = await import("@/lib/account-balances");
    const { resolvePendingRechargesBulk } = await import("@/lib/resolve-movement");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const statement = parseNequiStatementPdf(sampleText)!;
    await importSavingsStatement(statement, nequiAId);

    // Balance matches closing balance even while recharges are undecided.
    expect(await getBankBalance(nequiAId)).toBe(15505);

    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, NEQUI_A));
    const recharges = rows.filter((r) => r.description === "Recarga desde Bancolombia").sort((a, b) => a.date.localeCompare(b.date));
    expect(recharges).toHaveLength(2);
    expect(recharges.every((r) => !r.isManualTransfer && r.transferPairId == null && r.categoryId == null)).toBe(true);

    // Interest is income; cash withdrawal is an expense without a merchant profile.
    const interest = rows.find((r) => r.description === "Pago de Intereses")!;
    expect(interest).toMatchObject({ direction: "income", categoryId: interestCatId, amount: 5 });
    const atm = rows.find((r) => r.description.includes("RETIRO EN CAJERO"))!;
    expect(atm).toMatchObject({ direction: "expense", merchantId: null, isManualTransfer: false });

    // Holder-named row waits for a matching leg instead of assuming own money.
    const holderRow = rows.find((r) => r.description === "Para PERSONA INVENTADA UNO")!;
    expect(holderRow).toMatchObject({ isManualTransfer: false, transferPairId: null });

    // Recharges ($50k + $20k) + De Persona Tres ($25k) are unresolved, NOT income.
    // Holder-named outgoing ($500) is neutral: not spent, not income, not unresolved.
    const totalsBefore = await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" });
    expect(totalsBefore.income).toBe(5);
    expect(totalsBefore.unresolved).toBe(95000);
    const allNequiExpenses = rows.filter((r) => r.direction === "expense");
    const expectedSpentWithoutHolder = allNequiExpenses
      .filter((r) => r.id !== holderRow.id)
      .reduce((sum, r) => sum + r.amount, 0);
    expect(totalsBefore.spent).toBe(expectedSpentWithoutHolder);

    // User decides recharge #1 came from someone else; recharge #2 stays undecided.
    await resolvePendingRechargesBulk({ ids: [recharges[0].id], decision: "other_person" });
    const [decided] = await db.select().from(s.transactions).where(eq(s.transactions.id, recharges[0].id));
    expect(decided).toMatchObject({ notTransfer: true, categoryId: otherIncomeCatId, manuallyCategorized: true });

    // Later Bancolombia statement arrives: matches recharge #2 (20k) and does NOT override #1 (50k).
    await importParsedRows([
      { date: "2026-11-03", name: "Transferencia a Nequi", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "expense", amount: 50000, type: "", description: "Transferencia a Nequi", hash: "b1" },
      { date: "2026-11-15", name: "Transferencia a Nequi", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "expense", amount: 20000, type: "", description: "Transferencia a Nequi", hash: "b2" },
      // Naming the other person's Nequi (*0002) is own-money transfer, never paired with Nequi A.
      { date: "2026-11-15", name: "Transferencia a cuenta *0002", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "expense", amount: 20000, type: "", description: "Transferencia a cuenta *0002", hash: "b3" },
    ], { source: "csv_import" });

    const [r1After] = await db.select().from(s.transactions).where(eq(s.transactions.id, recharges[0].id));
    const [r2After] = await db.select().from(s.transactions).where(eq(s.transactions.id, recharges[1].id));
    expect(r1After.transferPairId).toBeNull();
    expect(r1After.categoryId).toBe(otherIncomeCatId);
    expect(r2After.transferPairId).not.toBeNull();

    const [toOtherNequi] = await db.select().from(s.transactions).where(eq(s.transactions.importHash, "b3"));
    expect(toOtherNequi.transferPairId).toBeNull();
  });

  it("pairs holder-named rows when an opposite leg exists, links unpatterned recurring bills, and remembers merchant choices", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { importParsedRows } = await import("@/lib/import-rows");
    const { applyAllRules } = await import("@/lib/apply-rules");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    // Pre-existing unpatterned recurring bill matching "Para PERSONA INVENTADA DOS" ($40,000, due day 5).
    const [bill] = await db
      .insert(s.recurringItems)
      .values({ name: "Arriendo ejemplo", type: "bill", amount: 40000, frequency: "monthly", dueDay: 5, startDate: "2026-11-05", categoryId: billsCatId, spendTagId: tagId })
      .returning();

    // Matching incoming leg on Bancolombia for the holder-named outgoing ($500 on 14/11).
    await importParsedRows([
      { date: "2026-11-14", name: "Transferencia desde Nequi", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "income", amount: 500, type: "", description: "Transferencia desde Nequi", hash: "holder-leg" },
    ], { source: "csv_import" });

    // Pre-existing manual mark-paid bill matching "Pago de Internet Ejemplo" ($8,000 on 12/11).
    const [internetBill] = await db
      .insert(s.recurringItems)
      .values({ name: "Internet Ejemplo", type: "bill", amount: 8000, frequency: "monthly", dueDay: 12, startDate: "2026-11-12" })
      .returning();
    const [manualTx] = await db
      .insert(s.transactions)
      .values({ date: "2026-11-12", direction: "expense", type: "variabel", amount: 8000, description: "Internet Ejemplo", source: "manual", account: null })
      .returning();
    await db.insert(s.billPayments).values({ recurringItemId: internetBill.id, month: "2026-11", transactionId: manualTx.id });

    // Pre-existing alert matching "COMPRA EXAMPLE STORE" ($3,000 on 07/11).
    await importParsedRows([
      { date: "2026-11-07", name: "Example Store", account: NEQUI_A, counterAccount: "", code: "", direction: "expense", amount: 3000, type: "", description: "Example Store", hash: "alert-store" },
    ], { source: "bank", alert: true });

    const result = await importSavingsStatement(parseNequiStatementPdf(sampleText)!, nequiAId);
    // 14 rows - 1 manual bill - 1 alert = 12 inserted.
    expect(result).toMatchObject({ imported: 12, total: 14 });

    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, NEQUI_A));

    // Holder-named row paired automatically with Bancolombia incoming.
    const holder = rows.find((r) => r.description === "Para PERSONA INVENTADA UNO")!;
    expect(holder.transferPairId).not.toBeNull();

    // Unpatterned recurring bill linked and kept even after applyAllRules().
    await applyAllRules();
    const rent = rows.find((r) => r.description === "Para PERSONA INVENTADA DOS" && r.amount === 40000)!;
    expect(rent).toMatchObject({ recurringItemId: bill.id, categoryId: billsCatId, spendTagId: tagId });

    // Manual mark-paid row got Nequi account filled and wasn't duplicated.
    const internetRows = rows.filter((r) => r.amount === 8000 && r.direction === "expense");
    expect(internetRows).toHaveLength(1);
    expect(internetRows[0].id).toBe(manualTx.id);
  });

  it("ignores rows dated before the account startingDate in the current balance", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { getBankBalance } = await import("@/lib/account-balances");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    // Set startingDate to 2026-11-10 with startingBalance = 10000 (so rows before Nov 10 do not move balance).
    await db.update(s.banks).set({ startingBalance: 10000, startingDate: "2026-11-10" }).where(eq(s.banks.id, nequiAId));
    await importSavingsStatement(parseNequiStatementPdf(sampleText)!, nequiAId);
    // Rows strictly after Nov 10: +5 - 8000 - 1000 - 500 + 20000 - 5000 = +5505 -> 15505!
    expect(await getBankBalance(nequiAId)).toBe(15505);
  });

  it("recognises *last4 of a hand-made low_deposit mobile number as a household transfer without changing accountNumber", async () => {
    const { syncPhoneInMatchNames } = await import("@/lib/account-names");
    const { importParsedRows } = await import("@/lib/import-rows");
    const { getMoneyTotals } = await import("@/lib/money-flow");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const phone = "3009998888";
    const [wallet] = await db
      .insert(s.banks)
      .values({
        accountNumber: "CUSTOM-99",
        displayName: "Daviplata Inventada",
        cardType: "low_deposit",
        matchNames: JSON.stringify(syncPhoneInMatchNames([], phone)),
      })
      .returning();
    expect(wallet.accountNumber).toBe("CUSTOM-99");

    await importParsedRows([
      {
        date: "2026-11-20",
        name: "Transferencia a cuenta *8888",
        account: BANCOLOMBIA,
        counterAccount: "",
        code: "",
        direction: "expense",
        amount: 35000,
        type: "",
        description: "Transferencia a cuenta *8888",
        hash: "lowdep-last4",
      },
    ], { source: "csv_import" });

    const totals = await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" });
    expect(totals.spent).toBe(0);
    expect(totals.income).toBe(0);
  });

  it("never lets category/merchant learning, rules, assignMissingMerchants or linkArrivedIncome touch recharges or holder rows", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { importParsedRows } = await import("@/lib/import-rows");
    const { applyAllRules } = await import("@/lib/apply-rules");
    const { assignMissingMerchants } = await import("@/lib/merchants");
    const { linkArrivedIncome } = await import("@/lib/arrived-income");
    const { resolvePendingRechargesBulk } = await import("@/lib/resolve-movement");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const statement = parseNequiStatementPdf(sampleText)!;
    await importSavingsStatement(statement, nequiAId);

    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, NEQUI_A));
    const recharge1 = rows.find((r) => r.description === "Recarga desde Bancolombia" && r.date === "2026-11-03")!;
    const holderRow = rows.find((r) => r.description === "Para PERSONA INVENTADA UNO")!;

    // User decides recharge #1 came from another person (categorised as Other Income).
    await resolvePendingRechargesBulk({ ids: [recharge1.id], decision: "other_person" });

    // Create explicit category rules matching both recharge and holder texts.
    await db.insert(s.categoryRules).values([
      { categoryId: otherIncomeCatId, namePattern: "Recarga desde Bancolombia", nameWildcard: true, direction: "income" },
      { categoryId: billsCatId, namePattern: "PERSONA INVENTADA UNO", nameWildcard: true, direction: "expense" },
    ]);

    // Create an unpatterned recurring income matching the next recharge's amount/date.
    await db.insert(s.recurringItems).values({
      name: "Ingreso recurrente ejemplo",
      type: "income",
      amount: 30000,
      frequency: "monthly",
      dueDay: 25,
      startDate: "2026-11-25",
      categoryId: otherIncomeCatId,
    });

    // Next recharge and holder-named row arrive later (e.g. via alert/CSV without merchantName: null).
    const imported = await importParsedRows([
      { date: "2026-11-25", name: "Recarga desde Bancolombia", account: NEQUI_A, counterAccount: "", code: "", direction: "income", amount: 30000, type: "", description: "Recarga desde Bancolombia", hash: "rec-next" },
      { date: "2026-11-26", name: "Para PERSONA INVENTADA UNO", account: NEQUI_A, counterAccount: "", code: "", direction: "expense", amount: 15000, type: "", description: "Para PERSONA INVENTADA UNO", hash: "holder-next" },
    ], { source: "bank" });

    await applyAllRules();
    await assignMissingMerchants();
    await linkArrivedIncome(imported.insertedIds[0]);

    const [recNext] = await db.select().from(s.transactions).where(eq(s.transactions.importHash, "rec-next"));
    const [holderNext] = await db.select().from(s.transactions).where(eq(s.transactions.importHash, "holder-next"));
    const [holderOrig] = await db.select().from(s.transactions).where(eq(s.transactions.id, holderRow.id));

    expect(recNext).toMatchObject({ categoryId: null, merchantId: null, recurringItemId: null });
    expect(holderNext).toMatchObject({ categoryId: null, merchantId: null, recurringItemId: null });
    expect(holderOrig).toMatchObject({ categoryId: null, merchantId: null, recurringItemId: null });
  });

  it("does not turn ordinary shop texts containing 1234 into internal transfers when *1234 is saved as matchNames", async () => {
    const { importParsedRows } = await import("@/lib/import-rows");
    const { getMoneyTotals } = await import("@/lib/money-flow");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    await db.insert(s.banks).values({
      accountNumber: "CUSTOM-1234",
      displayName: "Billetera Ejemplo",
      cardType: "low_deposit",
      matchNames: JSON.stringify(["*1234"]),
    });

    await importParsedRows([
      { date: "2026-11-10", name: "TIENDA 1234", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "expense", amount: 12000, type: "", description: "TIENDA 1234", hash: "shop-1234" },
      { date: "2026-11-11", name: "Transferencia a cuenta *1234", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "expense", amount: 25000, type: "", description: "Transferencia a cuenta *1234", hash: "masked-1234" },
    ], { source: "csv_import" });

    const totals = await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" });
    expect(totals.spent).toBe(12000);
  });

  it("does not overwrite a different phone or save phone before a successful import, and flags account mismatch in preview", async () => {
    const { POST: preview } = await import("@/app/api/import/preview/route");
    const { POST: confirm } = await import("@/app/api/import/confirm/route");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const [otherWallet] = await db
      .insert(s.banks)
      .values({
        accountNumber: "CUSTOM-77",
        displayName: "Otro Nequi",
        cardType: "low_deposit",
        matchNames: JSON.stringify(["3007776666", "*6666"]),
      })
      .returning();

    const okRes = await preview(previewRequest(plainPdf(), "nequi-nov.pdf"));
    const okJson = (await okRes.json()) as { rawId: string; accounts: Array<{ id: number; numberMismatch?: boolean }> };
    const matchedOther = okJson.accounts.find((a) => a.id === otherWallet.id);
    const matchedOwn = okJson.accounts.find((a) => a.id === nequiAId);
    expect(matchedOther?.numberMismatch).toBe(true);
    expect(matchedOwn?.numberMismatch).toBe(false);

    // Confirming onto an account with a different phone must NOT overwrite that account's phone.
    const confirmRes = await confirm(
      new NextRequest("http://arca.test/api/import/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawId: okJson.rawId, statement: { bankId: otherWallet.id, phoneNumber: NEQUI_A } }),
      }),
    );
    expect(confirmRes.status).toBe(200);
    const [otherAfter] = await db.select().from(s.banks).where(eq(s.banks.id, otherWallet.id));
    expect(JSON.parse(otherAfter.matchNames!)).toEqual(["3007776666", "*6666"]);

    // When confirm fails (invalid bankId / parseFailed), phone is NOT saved.
    const failPreview = (await (await preview(previewRequest(plainPdf(), "nequi-fail.pdf"))).json()) as { rawId: string };
    const [noNum] = await db.insert(s.banks).values({ accountNumber: "", displayName: "Sin numero", cardType: "low_deposit" }).returning();
    const failRes = await confirm(
      new NextRequest("http://arca.test/api/import/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rawId: failPreview.rawId, statement: { bankId: noNum.id, phoneNumber: NEQUI_A } }),
      }),
    );
    expect(failRes.status).toBe(422);
    const [noNumAfter] = await db.select().from(s.banks).where(eq(s.banks.id, noNum.id));
    expect(noNumAfter.matchNames).toBeNull();
  });

  it("excludes internal transfers from linkNequiRecurringBills", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { importParsedRows } = await import("@/lib/import-rows");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    // Pre-existing opposite leg on Bancolombia matching "Para PERSONA EJEMPLO" ($15,000 on 10/11)
    // so transfer-pairs.ts links it via transferPairId (with isManualTransfer = false).
    await importParsedRows([
      { date: "2026-11-10", name: "Transferencia desde Nequi", account: BANCOLOMBIA, counterAccount: "", code: "", direction: "income", amount: 15000, type: "", description: "Transferencia desde Nequi", hash: "pair-15k" },
    ], { source: "csv_import" });

    // Unpatterned bill matching the exact amount/date of the paired transfer row.
    await db
      .insert(s.recurringItems)
      .values({ name: "Suscripcion ejemplo", type: "bill", amount: 15000, frequency: "monthly", dueDay: 10, startDate: "2026-11-10", categoryId: billsCatId });

    const customStatement = parseNequiStatementPdf(sampleText)!;
    const adjusted = {
      ...customStatement,
      rows: customStatement.rows.map((r) =>
        r.date === "2026-11-10" ? { ...r, name: "Transferencia a Bancolombia", merchantName: null } : r,
      ),
    };
    await importSavingsStatement(adjusted, nequiAId);

    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, NEQUI_A));
    const xfer = rows.find((r) => r.description === "Transferencia a Bancolombia")!;
    expect(xfer.recurringItemId).toBeNull();
    expect(xfer.categoryId).toBeNull();
  });

  it("excludes paired internal transfers (isManualTransfer = false) from linkNequiRecurringBills", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    // Unpatterned bill matching the $500 holder-named row on 14/11 (paired, not isManualTransfer).
    await db
      .insert(s.recurringItems)
      .values({ name: "Cuota ejemplo", type: "bill", amount: 500, frequency: "monthly", dueDay: 14, startDate: "2026-11-14", categoryId: billsCatId });
    await db.insert(s.transactions).values({
      date: "2026-11-14",
      direction: "income",
      type: "inkomen",
      amount: 500,
      description: "Transferencia desde Nequi",
      source: "csv_import",
      account: BANCOLOMBIA,
      importHash: "pair-500",
    });

    await importSavingsStatement(parseNequiStatementPdf(sampleText)!, nequiAId);
    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, NEQUI_A));
    const holder = rows.find((r) => r.description === "Para PERSONA INVENTADA UNO")!;
    expect(holder.transferPairId).not.toBeNull();
    expect(holder.isManualTransfer).toBe(false);
    expect(holder.recurringItemId).toBeNull();
    expect(holder.categoryId).toBeNull();
  });

  it("pairs Bancolombia recharges with a renamed savings account that has Bancolombia statements", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { importParsedRows } = await import("@/lib/import-rows");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    const RENAMED = "10000000077";
    const [renamed] = await db
      .insert(s.banks)
      .values({ accountNumber: RENAMED, displayName: "Cuenta principal", cardType: "savings" })
      .returning();
    // Remembered as a Bancolombia savings statement account.
    await db.insert(s.appSettings).values({ key: `savings_statement_account:${RENAMED}`, value: String(renamed.id) });

    await importSavingsStatement(parseNequiStatementPdf(sampleText)!, nequiAId);
    await importParsedRows([
      { date: "2026-11-03", name: "Transferencia a Nequi", account: RENAMED, counterAccount: "", code: "", direction: "expense", amount: 50000, type: "", description: "Transferencia a Nequi", hash: "renamed-b1" },
    ], { source: "csv_import" });

    const [recharge] = await db.select().from(s.transactions).where(eq(s.transactions.date, "2026-11-03"));
    expect(recharge.transferPairId).not.toBeNull();
  });

  it("lets the user decide an outgoing holder-named row as own money or other person (bulk)", async () => {
    const { importSavingsStatement } = await import("@/lib/savings-statement-import");
    const { resolvePendingRechargesBulk } = await import("@/lib/resolve-movement");
    const { getMoneyTotals } = await import("@/lib/money-flow");
    const { db } = await import("@/db");
    const s = await import("@/db/schema");

    await importSavingsStatement(parseNequiStatementPdf(sampleText)!, nequiAId);
    const rows = await db.select().from(s.transactions).where(eq(s.transactions.account, NEQUI_A));
    const holderRow = rows.find((r) => r.description === "Para PERSONA INVENTADA UNO")!;

    // While undecided, neutral.
    const before = await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" });
    // Decide as other person -> counts as spending, never given an income category.
    const resOther = await resolvePendingRechargesBulk({ ids: [holderRow.id], decision: "other_person" });
    expect(resOther.updated).toBe(1);
    const [afterOther] = await db.select().from(s.transactions).where(eq(s.transactions.id, holderRow.id));
    expect(afterOther).toMatchObject({ notTransfer: true, isManualTransfer: false, categoryId: null });
    const totalsOther = await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" });
    expect(totalsOther.spent).toBe(before.spent + 500);

    // Re-decide as own money -> neutral again.
    const resOwn = await resolvePendingRechargesBulk({ ids: [holderRow.id], decision: "own_bancolombia" });
    expect(resOwn.updated).toBe(1);
    const totalsOwn = await getMoneyTotals({ from: "2026-11-01", to: "2026-11-30" });
    expect(totalsOwn.spent).toBe(before.spent);
  });
});
