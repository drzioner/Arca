// Picking the other account for a one-leg transfer moves both balances; the bank's real
// leg arriving later by alert/import replaces the generated counterpart without double
// counting. Every name and amount is made up.
import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => null, getCurrentUser: async () => ({ id: 1 }) }));
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 11, 20, 12));

const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";

const dbTools = async () => {
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  return { db, s };
};
async function balances() {
  const { getBankBalances } = await import("@/lib/account-balances");
  const rows = await getBankBalances();
  return Object.fromEntries(rows.map((r) => [r.accountNumber, r.balance]));
}
async function totals() {
  const { getMoneyTotals } = await import("@/lib/money-flow");
  const t = await getMoneyTotals({ from: "2026-12-01", to: "2026-12-31" });
  return { income: t.income, spent: t.spent, saved: t.saved, commitments: t.commitments };
}
async function addRow(values: {
  date?: string;
  direction: "income" | "expense";
  amount: number;
  description: string;
  account: string | null;
  source?: string;
  transferPairId?: number | null;
  transferType?: string | null;
  isManualTransfer?: boolean;
  notTransfer?: boolean;
  categoryId?: number | null;
}) {
  const { db, s } = await dbTools();
  const [row] = await db
    .insert(s.transactions)
    .values({
      ...values,
      date: values.date ?? "2026-12-10",
      direction: values.direction,
      type: values.direction === "income" ? "inkomen" : "variabel",
      amount: values.amount,
      description: values.description,
      account: values.account,
      source: values.source ?? "bank",
    })
    .returning();
  return row;
}
async function stored(id: number) {
  const { db, s } = await dbTools();
  return (await db.select().from(s.transactions).where(eq(s.transactions.id, id)))[0];
}

beforeAll(() => migrateTestDb());
afterAll(() => {
  vi.useRealTimers();
  removeTestDb();
});
beforeEach(async () => {
  await clearFixtures();
  const { db, s } = await dbTools();
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Ejemplo", cardType: "savings", startingBalance: 1_000_000, startingDate: "2026-12-01", startingIncludesDay: true },
    { accountNumber: CARD, displayName: "Tarjeta Ejemplo", cardType: "creditcard", startingBalance: -500_000, startingDate: "2026-12-01", startingIncludesDay: true },
    { accountNumber: WALLET, displayName: "Billetera Ejemplo", cardType: "debitcard", startingBalance: 100_000, startingDate: "2026-12-01", startingIncludesDay: true },
  ]);
});

describe("picking the other account of a transfer", () => {
  it("creates the counterpart on the card and moves both balances, still nothing spent or earned", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS });
    expect(await balances()).toMatchObject({ [SAVINGS]: 900_000, [CARD]: -500_000 });

    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD })).toEqual({});
    const saved = await stored(original.id);
    const counterpart = saved.transferPairId ? await stored(saved.transferPairId) : null;
    expect(saved).toMatchObject({ isManualTransfer: true, transferType: "credit_card_payment", counterAccount: CARD });
    expect(counterpart).toMatchObject({
      source: "manual_counterpart",
      account: CARD,
      direction: "income",
      amount: 100_000,
      isManualTransfer: true,
      transferType: "credit_card_payment",
      transferPairId: original.id,
      categoryId: null,
    });
    expect(await balances()).toMatchObject({ [SAVINGS]: 900_000, [CARD]: -400_000, [WALLET]: 100_000 });
    expect(await totals()).toEqual({ income: 0, spent: 0, saved: 0, commitments: 0 });
  });

  it("pairs with the other leg when it is already there instead of creating a counterpart", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const original = await addRow({ direction: "expense", amount: 80_000, description: "TRANSFERENCIA A WALLET", account: SAVINGS });
    const other = await addRow({ date: "2026-12-11", direction: "income", amount: 80_000, description: "RECARGA DESDE BANCO", account: WALLET });
    expect(await resolveMovement({ id: original.id, choice: "own_account", account: WALLET })).toEqual({});
    const { db, s } = await dbTools();
    const rows = await db.select().from(s.transactions);
    expect(rows.filter((r) => r.source === "manual_counterpart")).toHaveLength(0);
    expect(await stored(original.id)).toMatchObject({ transferPairId: other.id });
    expect(await stored(other.id)).toMatchObject({ transferPairId: original.id, isManualTransfer: true, notTransfer: false });
    expect(await balances()).toMatchObject({ [SAVINGS]: 920_000, [WALLET]: 180_000 });
    expect(await totals()).toEqual({ income: 0, spent: 0, saved: 0, commitments: 0 });
  });

  it("rejects a missing account, a display name or the same account", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const original = await addRow({ direction: "expense", amount: 5_000, description: "PAGO EJEMPLO", account: SAVINGS });
    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: "Tarjeta Ejemplo" })).toEqual({ error: "accountNotFound" });
    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: SAVINGS })).toEqual({ error: "sameAccount" });
    expect((await stored(original.id)).isManualTransfer).toBe(false);
  });

  it("does not capture a categorised refund that doesn't point at the source account, and never clears its category", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const { db, s } = await dbTools();
    const [refundCat] = await db.insert(s.categories).values({ name: "Reembolsos", group: "income" }).returning();
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS, date: "2026-12-10" });
    const refund = await addRow({
      direction: "income",
      amount: 100_000,
      description: "DEVOLUCION TIENDA",
      account: CARD,
      date: "2026-12-11",
      categoryId: refundCat.id,
    });
    await db.update(s.transactions).set({ manuallyCategorized: true }).where(eq(s.transactions.id, refund.id));

    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD })).toEqual({});
    const savedOriginal = await stored(original.id);
    expect(savedOriginal.transferPairId).not.toBe(refund.id);
    expect((await stored(savedOriginal.transferPairId!)).source).toBe("manual_counterpart");
    expect(await stored(refund.id)).toMatchObject({
      categoryId: refundCat.id,
      manuallyCategorized: true,
      transferPairId: null,
      isManualTransfer: false,
    });
    const { getMoneyTotals } = await import("@/lib/money-flow");
    expect((await getMoneyTotals({ from: "2026-12-01", to: "2026-12-31" })).income).toBe(100_000);
  });

  it("pairs a candidate that points at the source account beyond two days only when within the pairer's window", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const { db, s } = await dbTools();
    const [refundCat] = await db.insert(s.categories).values({ name: "Reembolsos", group: "income" }).returning();
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS, date: "2026-12-10" });
    const far = await addRow({
      direction: "income",
      amount: 100_000,
      description: "ABONO DESDE AHORROS",
      account: CARD,
      date: "2026-12-13",
      categoryId: refundCat.id,
    });
    await db.update(s.transactions).set({ counterAccount: SAVINGS }).where(eq(s.transactions.id, far.id));
    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD })).toEqual({});
    expect((await stored(original.id)).transferPairId).not.toBe(far.id);
    expect((await stored(original.id)).transferPairId).not.toBeNull();
  });

  it("pairs a real leg that points at the source account and keeps a user-set category", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const { db, s } = await dbTools();
    const [refundCat] = await db.insert(s.categories).values({ name: "Reembolsos", group: "income" }).returning();
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS, date: "2026-12-10" });
    const real = await addRow({
      direction: "income",
      amount: 100_000,
      description: "ABONO TARJETA",
      account: CARD,
      date: "2026-12-11",
      categoryId: refundCat.id,
    });
    await db.update(s.transactions).set({ counterAccount: SAVINGS }).where(eq(s.transactions.id, real.id));
    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD })).toEqual({});
    expect((await stored(original.id)).transferPairId).toBe(real.id);
    expect(await stored(real.id)).toMatchObject({ transferPairId: original.id, categoryId: refundCat.id });
  });

  it("normalises the picked account and keeps the counterpart in step with account changes", async () => {
    const { linkManualTransferCounterpart } = await import("@/lib/manual-transfer-counterpart");
    const { PATCH } = await import("@/app/api/transactions/route");
    const { NextRequest } = await import("next/server");
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS });
    const result = await linkManualTransferCounterpart({ transactionId: original.id, account: ` ${CARD.toLowerCase()} `, transferType: "credit_card_payment" });
    expect(result.error).toBeUndefined();
    const linked = await stored(original.id);
    expect(linked.counterAccount).toBe(CARD);
    const syntheticId = linked.transferPairId!;
    expect((await stored(syntheticId)).counterAccount).toBe(SAVINGS);

    const res = await PATCH(new NextRequest("http://arca.test/api/transactions", { method: "PATCH", body: JSON.stringify({ id: original.id, account: WALLET }) }));
    expect(res.status).toBe(200);
    expect(await stored(syntheticId)).toMatchObject({ counterAccount: WALLET });
  });

  it("removes the generated counterpart when the original is re-resolved to another choice", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS });
    expect(await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD })).toEqual({});
    const syntheticId = (await stored(original.id)).transferPairId!;
    expect(await stored(syntheticId)).toBeDefined();
    expect(await resolveMovement({ id: original.id, choice: "own_account" })).toEqual({});
    expect(await stored(syntheticId)).toBeUndefined();
    expect(await stored(original.id)).toMatchObject({ transferPairId: null, isManualTransfer: true, transferType: null });
  });

  it("replaces the generated counterpart when the real card leg arrives by alert, with no double count", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const { importParsedRows } = await import("@/lib/import-rows");
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS });
    await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD });
    const syntheticId = (await stored(original.id)).transferPairId!;

    const result = await importParsedRows(
      [{
        date: "2026-12-11",
        name: "ABONO SUCURSAL VIRTUAL",
        account: CARD,
        counterAccount: "",
        code: "",
        direction: "income",
        amount: 100_000,
        type: "",
        description: "ABONO SUCURSAL VIRTUAL",
        hash: "a".repeat(64),
      }],
      { source: "bank", alert: true },
    );
    expect(result.imported).toBe(1);
    const { db, s } = await dbTools();
    const rows = await db.select().from(s.transactions);
    expect(rows.find((r) => r.id === syntheticId)).toBeUndefined();
    const cardRows = rows.filter((r) => r.account === CARD);
    expect(cardRows).toHaveLength(1);
    const real = cardRows[0];
    expect(real).toMatchObject({
      direction: "income",
      amount: 100_000,
      account: CARD,
      isManualTransfer: true,
      transferPairId: original.id,
      categoryId: null,
      merchantId: null,
    });
    expect(await stored(original.id)).toMatchObject({ transferPairId: real.id });
    expect(await balances()).toMatchObject({ [SAVINGS]: 900_000, [CARD]: -400_000 });
    expect(await totals()).toEqual({ income: 0, spent: 0, saved: 0, commitments: 0 });

    // A re-sent alert is a duplicate and changes nothing.
    const again = await importParsedRows(
      [{ date: "2026-12-11", name: "ABONO SUCURSAL VIRTUAL", account: CARD, counterAccount: "", code: "", direction: "income", amount: 100_000, type: "", description: "ABONO SUCURSAL VIRTUAL", hash: "a".repeat(64) }],
      { source: "bank", alert: true },
    );
    expect(again.skipped).toBe(1);
    expect((await db.select().from(s.transactions)).filter((r) => r.account === CARD)).toHaveLength(1);
  });

  it("removes the generated counterpart when the owner says it is not a transfer or deletes the leg", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const { PATCH, DELETE } = await import("@/app/api/transactions/route");
    const { NextRequest } = await import("next/server");
    const { db, s } = await dbTools();
    const send = (method: string, body: unknown) => new NextRequest("http://arca.test/api/transactions", { method, body: JSON.stringify(body) });
    const original = await addRow({ direction: "expense", amount: 100_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS });
    await resolveMovement({ id: original.id, choice: "credit_card_payment", account: CARD });
    const syntheticId = (await stored(original.id)).transferPairId!;
    expect(await balances()).toMatchObject({ [SAVINGS]: 900_000, [CARD]: -400_000 });

    const res = await PATCH(send("PATCH", { id: original.id, isManualTransfer: false, notTransfer: true }));
    expect(res.status).toBe(200);
    expect(await stored(syntheticId)).toBeUndefined();
    expect((await stored(original.id)).transferPairId).toBeNull();
    expect(await balances()).toMatchObject({ [SAVINGS]: 900_000, [CARD]: -500_000 });

    // Again with a fresh counterpart, deleting the original removes it too.
    await resolveMovement({ id: original.id, choice: "own_account", account: WALLET });
    await PATCH(send("PATCH", { id: original.id, isManualTransfer: true, notTransfer: false }));
    await resolveMovement({ id: original.id, choice: "own_account", account: WALLET });
    const counterpartId = (await stored(original.id)).transferPairId!;
    await DELETE(send("DELETE", { id: original.id }));
    expect(await stored(original.id)).toBeUndefined();
    expect(await stored(counterpartId)).toBeUndefined();
    expect(await db.select().from(s.transactions)).toHaveLength(0);
  });

  it("does not let a statement match the generated counterpart; its real row imports and merges", async () => {
    const { resolveMovement } = await import("@/lib/resolve-movement");
    const { db, s } = await dbTools();
    await db.insert(s.banks).values({ accountNumber: "CC-STATEMENT-4321", displayName: "Tarjeta Extracto", cardType: "creditcard" });
    const original = await addRow({ direction: "expense", amount: 1_000_000, description: "PAGO TARJETA CREDITO VISA", account: SAVINGS, date: "2026-12-03" });
    await resolveMovement({ id: original.id, choice: "credit_card_payment", account: "CC-STATEMENT-4321" });
    const syntheticId = (await stored(original.id)).transferPairId!;

    const fixture = fs.readFileSync("tests/fixtures/bancolombia-statement.txt", "utf8").replaceAll("/12/2026", "/12/2026");
    const { buildStatementPreview, buildStatementPreviewForRawId } = await import("@/lib/statement-preview");
    const [cardBank] = await db.select().from(s.banks).where(eq(s.banks.accountNumber, "CC-STATEMENT-4321"));
    const first = await buildStatementPreview(fixture, null);
    const preview = await buildStatementPreviewForRawId(first!.rawId, cardBank.id);
    const paymentRow = preview!.rows.find((r) => r.kind === "payment" && r.amount === 1_000_000)!;
    // The statement's own ABONO is new (not matched to the generated counterpart).
    expect(paymentRow.status).toBe("new");
    expect(paymentRow.matchedId).toBeNull();
    expect(preview!.otherRecorded.some((r) => r.id === syntheticId)).toBe(false);

    const { importCardStatement } = await import("@/lib/card-statement-import");
    await importCardStatement(fixture, cardBank.id);
    expect(await stored(syntheticId)).toBeUndefined();
    const cardRows = (await db.select().from(s.transactions)).filter((r) => r.account === "CC-STATEMENT-4321" && r.amount === 1_000_000 && r.direction === "income");
    expect(cardRows).toHaveLength(1);
    expect(cardRows[0]).toMatchObject({ transferPairId: original.id, isManualTransfer: true, categoryId: null });
    expect(await stored(original.id)).toMatchObject({ transferPairId: cardRows[0].id });
  });
});
