// Own money arriving through POST /api/ingest (always without a counter account), one leg
// at a time and in either order, and the same money told twice (an e-mail and a
// statement). Every account, name and amount is made up.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const TOKEN = "ingest-own-money-token-0123456789abcdef";
const SAVINGS = "00000000001";
const CARD = "TC0000004242";
const WALLET = "3000000001";

let serial = 0;
type Alert = readonly [account: string, date: string, direction: "income" | "expense", amount: number, merchant: string, fingerprint?: string, destination?: string, time?: string];
async function alert(...[account, date, direction, amount, merchant, fingerprint, destination, time = "10:00"]: Alert) {
  const { POST } = await import("@/app/api/ingest/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ account, occurredAt: `${date}T${time}`, amount, currency: "COP", direction, merchant, destination, fingerprint: fingerprint ?? String(++serial).padStart(64, "0") }),
    }),
  );
  return (await res.json()).status as string;
}

async function rows() {
  const { db } = await import("@/db");
  const { transactions } = await import("@/db/schema");
  const { outOfReportsExpr } = await import("@/lib/internal-transfers");
  const { getTableColumns } = await import("drizzle-orm");
  return db.select({ ...getTableColumns(transactions), out: outOfReportsExpr }).from(transactions).orderBy(transactions.id);
}

async function balances() {
  const { getBankBalances } = await import("@/lib/account-balances");
  const rows = await getBankBalances();
  return Object.fromEntries(rows.map((r) => [r.accountNumber, r.balance]));
}

async function totals() {
  const { getMoneyTotals } = await import("@/lib/money-flow");
  const t = await getMoneyTotals({ from: "2026-06-01", to: "2026-06-30" });
  return { income: t.income, spent: t.spent };
}

async function sqliteClient(): Promise<Database.Database> {
  const { db } = await import("@/db");
  return (db as unknown as { $client: Database.Database }).$client;
}

beforeAll(async () => {
  process.env.INGEST_TOKEN = TOKEN;
  migrateTestDb();
  await clearFixtures();
  const { db } = await import("@/db");
  const s = await import("@/db/schema");
  await db.insert(s.appSettings).values({ key: "default_currency", value: "COP" });
  await db.insert(s.banks).values([
    { accountNumber: SAVINGS, displayName: "Ahorros Bancolombia", cardType: "debitcard" },
    { accountNumber: CARD, displayName: "Tarjeta Bancolombia", cardType: "creditcard" },
    { accountNumber: WALLET, displayName: "Nequi", cardType: "debitcard" },
  ]);
});

afterAll(() => {
  delete process.env.INGEST_TOKEN;
  removeTestDb();
});

beforeEach(async () => {
  const { db } = await import("@/db");
  const { sql } = await import("drizzle-orm");
  for (const table of ["alert_claims", "bill_payments", "transactions", "recurring_items", "merchants", "categories"]) await db.run(sql.raw(`DELETE FROM ${table}`));
});

describe("own money through /api/ingest", () => {
  it("leaves the destination empty when the alert only has the last digits", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", 12000, "Transferencia a cuenta *0001");
    const [row] = await rows();
    expect(row.counterAccount || null).toBeNull();
  });

  it("lets the full destination decide over the last digits", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", 14000, "Transferencia a cuenta *0001", undefined, "3999990001");
    await alert(SAVINGS, "2026-06-11", "expense", 15000, "Transferencia a cuenta *0001", undefined, "3000000001");
    const [stranger, own] = await rows();
    // The last digits are those of an own account, the whole number is not.
    expect(stranger.counterAccount || null).toBeNull();
    expect([own.counterAccount, Boolean(own.out)]).toEqual([WALLET, true]);
  });

  const legs: Record<"payment" | "advance" | "topUp", [Alert, Alert]> = {
    payment: [
      [SAVINGS, "2026-06-10", "expense", 900000, "PAGO SUC VIRT TC VISA"],
      [CARD, "2026-06-11", "income", 900000, "ABONO SUCURSAL VIRTUAL"],
    ],
    advance: [
      [CARD, "2026-06-10", "expense", 500000, "AVANCE SUCURSAL VIRTUAL"],
      [SAVINGS, "2026-06-10", "income", 500000, "ABONO SUCURSAL VIRTUAL"],
    ],
    topUp: [
      [SAVINGS, "2026-06-10", "expense", 200000, "TRANSFERENCIA A NEQUI"],
      [WALLET, "2026-06-10", "income", 200000, "RECARGA DESDE BANCOLOMBIA"],
    ],
  };

  it.each(Object.entries(legs))("%s: both legs end out of every total and paired, in either order", async (_name, [a, b]) => {
    for (const order of [[a, b], [b, a]]) {
      const { db } = await import("@/db");
      const { transactions } = await import("@/db/schema");
      await db.delete(transactions);
      for (const leg of order) await alert(...leg);
      const stored = await rows();
      expect(stored.map((r) => !!r.out)).toEqual([true, true]);
      expect(stored[0].transferPairId).toBe(stored[1].id);
      expect(stored[1].transferPairId).toBe(stored[0].id);
    }
  });

  it("a card payment or an advance is known before its other leg arrives; a bank recharge waits for a match", async () => {
    await alert(...legs.payment[0]);
    await alert(...legs.advance[0]);
    await alert(...legs.topUp[1]);
    const stored = await rows();
    expect(stored.map((r) => !!r.out)).toEqual([true, true, false]);
    expect(stored.map((r) => r.transferType)).toEqual(["credit_card_payment", "cash_advance", null]);
  });

  it("the landing leg of an advance is the advance too, not a card payment", async () => {
    for (const leg of legs.advance) await alert(...leg);
    expect((await rows()).map((r) => r.transferType)).toEqual(["cash_advance", "cash_advance"]);
  });

  it("money to and from other people is never own money, not even through Nequi", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", 50000, "TRANSFERENCIA A NEQUI PERSONA EJEMPLO");
    await alert(WALLET, "2026-06-10", "income", 50000, "TRANSFERENCIA DE PERSONA DISTINTA");
    await alert(SAVINGS, "2026-06-10", "income", 700000, "ABONO EN CHEQUE");
    const stored = await rows();
    expect(stored.map((r) => !!r.out)).toEqual([false, false, false]);
    expect(stored.map((r) => r.transferPairId)).toEqual([null, null, null]);
    const { getNeedsReviewTransactions } = await import("@/lib/needs-review");
    expect(await getNeedsReviewTransactions()).toHaveLength(3);
  });

  it("what a transfer to somebody was for doesn't file the money that comes back", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [rent] = await db.insert(s.categories).values({ name: "Arriendo", group: "", budgetType: "nodig" }).returning();
    await db.insert(s.transactions).values({ date: "2026-05-10", direction: "expense", type: "variabel", amount: 100, description: "PERSONA EJEMPLO", categoryId: rent.id, manuallyCategorized: true });
    await alert(SAVINGS, "2026-06-10", "income", 80000, "PERSONA EJEMPLO");
    await alert(SAVINGS, "2026-06-10", "expense", 80000, "PERSONA EJEMPLO");
    expect((await rows()).slice(1).map((r) => r.categoryId)).toEqual([null, rent.id]);
  });

  it("a recurring income is a salary whatever its text says", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.recurringItems).values({ name: "Salario", type: "income", amount: 3000000, frequency: "monthly", dueDay: 10, matchPattern: "TRANSFERENCIA DESDE BANCOLOMBIA" });
    await alert(WALLET, "2026-06-10", "income", 3000000, "TRANSFERENCIA DESDE BANCOLOMBIA");
    const [row] = await rows();
    expect(row).toMatchObject({ isManualTransfer: false });
    expect(row.recurringItemId).not.toBeNull();
  });
});

describe("savings interest by e-mail", () => {
  it.each([
    ["the household's interest income", "Rendimientos", null],
    ["Other Income when there is none", "Otros ingresos", "Other Income"],
  ])("is filed under %s", async (_name, name, configKey) => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [category] = await db.insert(s.categories).values({ name, group: "income", configKey }).returning();
    await alert(SAVINGS, "2026-06-30", "income", 1200, "ABONO INTERESES AHORROS");
    await alert(SAVINGS, "2026-06-30", "income", 1300, "INTERESES PERSONA EJEMPLO");
    await alert(SAVINGS, "2026-06-30", "expense", 1400, "INTERESES");
    await alert(CARD, "2026-06-30", "income", 1500, "ABONO INTERESES");
    expect((await rows()).map((r) => r.categoryId)).toEqual([category.id, null, null, null]);
  });
});

describe("a text that names an own account but pays somebody else", () => {
  const PAID = ["PAGO A NEQUI PERSONA EJEMPLO", "PAGO A NEQUI", "QR NEQUI TIENDA EJEMPLO", "COMPRA QR NEQUI", "NEQUI PERSONA EJEMPLO", "TRANSFERENCIA A NEQUI 300 999 9999", "TRANSFERENCIA NEQUI PERSONA EJEMPLO"];

  it.each(PAID)("«%s» counts, also filed by a rule", async (text) => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await alert(SAVINGS, "2026-06-10", "expense", 50000, text);
    const [food] = await db.insert(s.categories).values({ name: "Mercado", group: "", budgetType: "nodig" }).returning();
    const [rule] = await db.insert(s.categoryRules).values({ categoryId: food.id, namePattern: "NEQUI" }).returning();
    await alert(SAVINGS, "2026-06-11", "expense", 60000, text);
    await db.delete(s.categoryRules);
    expect(rule.id).toBeGreaterThan(0);
    const stored = await rows();
    expect(stored.map((r) => !!r.out)).toEqual([false, false]);
    expect(stored[1].categoryId).toBe(food.id);
  });

  it("the bank's own counter account outranks the text", async () => {
    const { importParsedRows } = await import("@/lib/import-rows");
    const row = { date: "2026-06-10", name: "PAGO A NEQUI PERSONA EJEMPLO", account: SAVINGS, code: "", direction: "expense" as const, amount: 50000, type: "", description: "" };
    await importParsedRows([{ ...row, counterAccount: WALLET, hash: "c1" }, { ...row, amount: 60000, counterAccount: "3009999999", hash: "c2" }]);
    expect((await rows()).map((r) => !!r.out)).toEqual([true, false]);
  });

  it("a wallet kept by hand under that name changes nothing", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [kept] = await db.insert(s.vermogenAccounts).values({ name: "Billetera", type: "betaalrekening", matchNames: JSON.stringify(["Nequi"]) }).returning();
    await alert(SAVINGS, "2026-06-10", "expense", 50000, "PAGO A NEQUI PERSONA EJEMPLO");
    await alert(SAVINGS, "2026-06-10", "expense", 70000, "TRANSFERENCIA A NEQUI");
    const { eq } = await import("drizzle-orm");
    expect((await rows()).map((r) => !!r.out)).toEqual([false, true]);
    await db.delete(s.vermogenAccounts).where(eq(s.vermogenAccounts.id, kept.id));
  });

  it("a payment through the wallet still pairs with the top-up it was", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", 50000, "PAGO A NEQUI");
    await alert(WALLET, "2026-06-10", "income", 50000, "RECARGA DESDE BANCOLOMBIA");
    expect((await rows()).map((r) => !!r.out)).toEqual([true, true]);
  });
});

describe("the same money told twice", () => {
  const insertStatementRow = async (date: string, amount: number, hash: string) => {
    const { importParsedRows } = await import("@/lib/import-rows");
    await importParsedRows([{ date, name: "TIENDA EJEMPLO", account: SAVINGS, counterAccount: "", code: "", direction: "expense", amount, type: "", description: "TIENDA EJEMPLO", hash }]);
  };

  it("an e-mail about a row the statement brought adds nothing, however often it is sent", async () => {
    await insertStatementRow("2026-06-11", 45000, "s1");
    const fingerprint = "a".repeat(64);
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "Tienda", fingerprint)).toBe("duplicate");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "Tienda", fingerprint)).toBe("duplicate");
    expect(await rows()).toHaveLength(1);
  });

  it("one recorded row answers for one alert: a later equal purchase is its own row", async () => {
    await insertStatementRow("2026-06-10", 45000, "s1");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "Tienda")).toBe("duplicate");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "Tienda", undefined, undefined, "15:00")).toBe("created");
    expect(await rows()).toHaveLength(2);
  });

  it("a purchase after the statement, or on another account, is new", async () => {
    await insertStatementRow("2026-06-10", 45000, "s1");
    expect(await alert(SAVINGS, "2026-06-11", "expense", 45000, "Tienda")).toBe("created");
    expect(await alert(WALLET, "2026-06-10", "expense", 45000, "Tienda")).toBe("created");
  });

  it("records the same alert sent by SMS and e-mail with different fingerprints once", async () => {
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "RAPPI", "a".repeat(64))).toBe("created");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "RAPPI", "b".repeat(64))).toBe("duplicate");
    expect(await rows()).toHaveLength(1);
  });

  it("records a transfer alert sent twice once, with a single counterpart", async () => {
    expect(await alert(SAVINGS, "2026-06-10", "expense", 200_000, "TRANSFERENCIA A NEQUI", "c".repeat(64), WALLET)).toBe("created");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 200_000, "TRANSFERENCIA A NEQUI", "d".repeat(64), WALLET)).toBe("duplicate");
    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(stored.filter((r) => r.source === "manual_counterpart")).toHaveLength(1);
  });

  it("keeps two identical purchases five minutes apart", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", 45000, "RAPPI", undefined, undefined, "10:00");
    await alert(SAVINGS, "2026-06-10", "expense", 45000, "RAPPI", undefined, undefined, "10:05");
    expect(await rows()).toHaveLength(2);
  });

  it("keeps transfers to different destinations at the same minute apart", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", 200_000, "Transferencia a cuenta *4559");
    await alert(SAVINGS, "2026-06-10", "expense", 200_000, "Transferencia a cuenta *9999");
    expect((await rows()).map((r) => r.description)).toEqual(["Transferencia a cuenta *4559", "Transferencia a cuenta *9999"]);
  });

  it("keeps transfers with the same merchant and minute apart when their destinations differ", async () => {
    expect(await alert(SAVINGS, "2026-06-10", "expense", 200_000, "TRANSFERENCIA NEQUI", undefined, WALLET)).toBe("created");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 200_000, "TRANSFERENCIA NEQUI", undefined, "3999990001")).toBe("created");
    const stored = await rows();
    expect(stored.filter((r) => r.source === "bank")).toHaveLength(2);
    expect(stored.filter((r) => r.source === "manual_counterpart")).toHaveLength(1);
    expect(stored.find((r) => r.source === "manual_counterpart")?.account).toBe(WALLET);
  });

  it("records a purchase sent by SMS and e-mail once when only one copy carries the digits", async () => {
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "Compra RAPPI *4559", "a".repeat(64))).toBe("created");
    expect(await alert(SAVINGS, "2026-06-10", "expense", 45000, "Compra RAPPI", "b".repeat(64))).toBe("duplicate");
    expect(await rows()).toHaveLength(1);
  });
});

describe("bank alerts naming an own destination account", () => {
  const AMOUNT = 200_000;

  it("moves both balances at once through one generated counterpart", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", AMOUNT, "TRANSFERENCIA A NEQUI", undefined, WALLET);
    const stored = await rows();
    expect(stored).toHaveLength(2);
    const original = stored.find((r) => r.source === "bank")!;
    const counterpart = stored.find((r) => r.source === "manual_counterpart")!;
    expect(original).toMatchObject({
      account: SAVINGS,
      counterAccount: WALLET,
      isManualTransfer: true,
      notTransfer: false,
      transferPairId: counterpart.id,
    });
    expect(counterpart).toMatchObject({
      date: "2026-06-10",
      direction: "income",
      type: "inkomen",
      amount: AMOUNT,
      description: "Transferencia entre cuentas propias",
      categoryId: null,
      merchantId: null,
      manuallyCategorized: true,
      source: "manual_counterpart",
      isManualTransfer: true,
      notTransfer: false,
      transferPairId: original.id,
      account: WALLET,
      counterAccount: SAVINGS,
    });
    expect(await balances()).toMatchObject({ [SAVINGS]: -AMOUNT, [WALLET]: AMOUNT });
    expect(await totals()).toEqual({ income: 0, spent: 0 });
  });

  it("lets the destination's real alert replace the counterpart and pair both real rows", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", AMOUNT, "TRANSFERENCIA A NEQUI", undefined, WALLET);
    await alert(WALLET, "2026-06-11", "income", AMOUNT, "RECARGA DESDE BANCOLOMBIA");
    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(stored.some((r) => r.source === "manual_counterpart")).toBe(false);
    const outgoing = stored.find((r) => r.account === SAVINGS)!;
    const incoming = stored.find((r) => r.account === WALLET)!;
    expect(outgoing.transferPairId).toBe(incoming.id);
    expect(incoming.transferPairId).toBe(outgoing.id);
    expect(incoming).toMatchObject({ isManualTransfer: true, notTransfer: false });
    expect(await balances()).toMatchObject({ [SAVINGS]: -AMOUNT, [WALLET]: AMOUNT });
    expect(await totals()).toEqual({ income: 0, spent: 0 });
  });

  it("pairs with the destination's real alert when it arrived first", async () => {
    await alert(WALLET, "2026-06-10", "income", AMOUNT, "RECARGA DESDE BANCOLOMBIA");
    await alert(SAVINGS, "2026-06-10", "expense", AMOUNT, "TRANSFERENCIA A NEQUI", undefined, WALLET);
    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(stored.some((r) => r.source === "manual_counterpart")).toBe(false);
    const incoming = stored.find((r) => r.account === WALLET)!;
    const outgoing = stored.find((r) => r.account === SAVINGS)!;
    expect(outgoing).toMatchObject({ counterAccount: WALLET, transferPairId: incoming.id });
    expect(incoming).toMatchObject({ transferPairId: outgoing.id, isManualTransfer: true, notTransfer: false });
    expect(await balances()).toMatchObject({ [SAVINGS]: -AMOUNT, [WALLET]: AMOUNT });
    expect(await totals()).toEqual({ income: 0, spent: 0 });
  });

  it("leaves a third party's account alone", async () => {
    await alert(SAVINGS, "2026-06-10", "expense", AMOUNT, "TRANSFERENCIA A TERCERO", undefined, "3999990001");
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ source: "bank", counterAccount: null });
    expect(stored.some((r) => r.source === "manual_counterpart")).toBe(false);
    expect((await balances())[WALLET]).toBe(0);
  });

  it("sets the destination for an account kept by hand without creating a bank counterpart", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [kept] = await db
      .insert(s.vermogenAccounts)
      .values({ name: "Billetera", type: "betaalrekening", accountNumber: "4000000001" })
      .returning();
    try {
      await alert(SAVINGS, "2026-06-10", "expense", AMOUNT, "TRANSFERENCIA A BILLETERA", undefined, "4000000001");
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ source: "bank", account: SAVINGS, counterAccount: "4000000001" });
      expect(stored.some((r) => r.source === "manual_counterpart")).toBe(false);
    } finally {
      await db.delete(s.vermogenAccounts).where(eq(s.vermogenAccounts.id, kept.id));
    }
  });
});

describe("backfillAlertTransferCounterparts", () => {
  const KEY = "alert_counterparts_backfilled_1_54_1";

  async function setWalletAnchor(anchor: {
    startingBalance?: number | null;
    startingDate?: string | null;
    startingIncludesDay?: boolean | null;
    startingAfterId?: number | null;
  }) {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await db
      .update(s.banks)
      .set({
        startingBalance: anchor.startingBalance ?? null,
        startingDate: anchor.startingDate ?? null,
        startingIncludesDay: anchor.startingIncludesDay ?? null,
        startingAfterId: anchor.startingAfterId ?? null,
      })
      .where(eq(s.banks.accountNumber, WALLET));
  }

  async function bankAlertRow(
    values: {
      date?: string;
      account?: string;
      counterAccount?: string;
      direction?: "income" | "expense";
      amount?: number;
      description?: string;
      transferType?: string | null;
    } = {},
  ) {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [row] = await db
      .insert(s.transactions)
      .values({
        date: values.date ?? "2026-06-10",
        direction: values.direction ?? "expense",
        type: (values.direction ?? "expense") === "income" ? "inkomen" : "variabel",
        amount: values.amount ?? 200_000,
        description: values.description ?? "TRANSFERENCIA A NEQUI",
        account: values.account ?? SAVINGS,
        counterAccount: values.counterAccount ?? WALLET,
        source: "bank",
        ...(values.transferType !== undefined ? { transferType: values.transferType } : {}),
      })
      .returning();
    return row;
  }

  async function runBackfill() {
    const { backfillAlertTransferCounterparts } = await import("@/lib/manual-transfer-counterpart");
    return backfillAlertTransferCounterparts(await sqliteClient());
  }

  beforeEach(async () => {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    await db.run(sql.raw("DELETE FROM month_closures"));
    await db.run(sql.raw("DELETE FROM vermogen_accounts"));
    await db.run(sql.raw(`DELETE FROM app_settings WHERE key = '${KEY}'`));
    await setWalletAnchor({});
  });

  afterEach(async () => {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    await db.run(sql.raw("DELETE FROM month_closures"));
    await db.run(sql.raw(`DELETE FROM app_settings WHERE key = '${KEY}'`));
    await setWalletAnchor({});
  });

  it("creates a counterpart when the destination has no starting date", async () => {
    await setWalletAnchor({ startingBalance: 100_000, startingDate: null });
    const row = await bankAlertRow();
    expect(await runBackfill()).toBe(1);
    const stored = await rows();
    const counterpart = stored.find((r) => r.source === "manual_counterpart");
    expect(counterpart).toMatchObject({
      date: row.date,
      direction: "income",
      type: "inkomen",
      amount: row.amount,
      description: "Transferencia entre cuentas propias",
      categoryId: null,
      merchantId: null,
      manuallyCategorized: true,
      isManualTransfer: true,
      notTransfer: false,
      transferPairId: row.id,
      account: WALLET,
      counterAccount: SAVINGS,
    });
    expect(stored.find((r) => r.id === row.id)).toMatchObject({
      transferPairId: counterpart!.id,
      isManualTransfer: true,
      notTransfer: false,
      counterAccount: WALLET,
    });
  });

  it("creates a counterpart when the movement is after the starting date", async () => {
    await setWalletAnchor({ startingBalance: 100_000, startingDate: "2026-06-01", startingIncludesDay: true });
    await bankAlertRow({ date: "2026-06-10" });
    expect(await runBackfill()).toBe(1);
    expect((await rows()).filter((r) => r.source === "manual_counterpart")).toHaveLength(1);
  });

  it("creates a counterpart when the starting balance excludes its day", async () => {
    await setWalletAnchor({ startingBalance: 100_000, startingDate: "2026-06-10", startingIncludesDay: false });
    await bankAlertRow({ date: "2026-06-10" });
    expect(await runBackfill()).toBe(1);
    expect((await rows()).filter((r) => r.source === "manual_counterpart")).toHaveLength(1);
  });

  it("creates a counterpart for a movement recorded after a same-day anchor", async () => {
    const row = await bankAlertRow({ date: "2026-06-10" });
    await setWalletAnchor({
      startingBalance: 100_000,
      startingDate: "2026-06-10",
      startingIncludesDay: true,
      startingAfterId: row.id - 1,
    });
    expect(await runBackfill()).toBe(1);
    expect((await rows()).filter((r) => r.source === "manual_counterpart")).toHaveLength(1);
  });

  it("treats a null startingIncludesDay as including the day", async () => {
    const row = await bankAlertRow({ date: "2026-06-10" });
    await setWalletAnchor({
      startingBalance: 100_000,
      startingDate: "2026-06-10",
      startingIncludesDay: null,
      startingAfterId: row.id - 1,
    });
    expect(await runBackfill()).toBe(1);
  });

  it("pairs with an existing real leg instead of creating a synthetic", async () => {
    await setWalletAnchor({ startingBalance: 100_000, startingDate: null });
    const incoming = await bankAlertRow({
      account: WALLET,
      counterAccount: "",
      direction: "income",
      date: "2026-06-11",
      description: "RECARGA DESDE BANCOLOMBIA",
    });
    const original = await bankAlertRow({ date: "2026-06-10", transferType: "savings" });
    expect(await runBackfill()).toBe(1);
    const stored = await rows();
    expect(stored.filter((r) => r.source === "manual_counterpart")).toHaveLength(0);
    expect(stored.find((r) => r.id === original.id)).toMatchObject({
      transferPairId: incoming.id,
      isManualTransfer: true,
      notTransfer: false,
      counterAccount: WALLET,
    });
    expect(stored.find((r) => r.id === incoming.id)).toMatchObject({
      transferPairId: original.id,
      isManualTransfer: true,
      notTransfer: false,
      transferType: "savings",
    });
  });

  it("skips a movement before the starting date", async () => {
    await setWalletAnchor({ startingBalance: 100_000, startingDate: "2026-06-15", startingIncludesDay: true });
    const row = await bankAlertRow({ date: "2026-06-10" });
    expect(await runBackfill()).toBe(0);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: row.id, transferPairId: null, isManualTransfer: false });
  });

  it("skips a same-day movement recorded within the starting balance", async () => {
    const row = await bankAlertRow({ date: "2026-06-10" });
    await setWalletAnchor({
      startingBalance: 100_000,
      startingDate: "2026-06-10",
      startingIncludesDay: true,
      startingAfterId: row.id,
    });
    expect(await runBackfill()).toBe(0);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: row.id, transferPairId: null, isManualTransfer: false });
  });

  it("skips a movement in a closed month", async () => {
    const row = await bankAlertRow({ date: "2026-06-10" });
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    await db.insert(s.monthClosures).values({ month: "2026-06", periodFrom: "2026-06-01", periodTo: "2026-06-30" });
    expect(await runBackfill()).toBe(0);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: row.id, transferPairId: null, isManualTransfer: false });
  });

  it("is idempotent on a second run", async () => {
    await bankAlertRow();
    expect(await runBackfill()).toBe(1);
    expect(await runBackfill()).toBe(0);
    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(stored.filter((r) => r.source === "manual_counterpart")).toHaveLength(1);
    const sqlite = await sqliteClient();
    const marker = sqlite.prepare("SELECT value FROM app_settings WHERE key = ?").get(KEY) as { value: string } | undefined;
    expect(marker?.value).toBeTruthy();
  });

  it("does not swallow a categorised real destination row that does not point at the source", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const [category] = await db.insert(s.categories).values({ name: "Devolución", group: "", budgetType: "nodig" }).returning();
    const [candidate] = await db
      .insert(s.transactions)
      .values({
        date: "2026-06-10",
        direction: "income",
        type: "inkomen",
        amount: 200_000,
        description: "DEVOLUCION TIENDA",
        account: WALLET,
        counterAccount: "",
        categoryId: category.id,
        manuallyCategorized: true,
        source: "csv_import",
      })
      .returning();
    const row = await bankAlertRow();
    expect(await runBackfill()).toBe(1);
    const stored = await rows();
    const counterpart = stored.find((r) => r.source === "manual_counterpart");
    expect(counterpart).toMatchObject({
      direction: "income",
      account: WALLET,
      counterAccount: SAVINGS,
      transferPairId: row.id,
    });
    expect(stored.find((r) => r.id === candidate.id)).toMatchObject({
      categoryId: category.id,
      transferPairId: null,
    });
    expect(stored.find((r) => r.id === row.id)).toMatchObject({ transferPairId: counterpart!.id });
  });

  it("leaves a third-party counter account untouched", async () => {
    const row = await bankAlertRow({ counterAccount: "3999990001" });
    expect(await runBackfill()).toBe(0);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: row.id,
      transferPairId: null,
      isManualTransfer: false,
      counterAccount: "3999990001",
    });
    expect(stored.some((r) => r.source === "manual_counterpart")).toBe(false);
  });

  it("leaves a destination kept by hand without a bank counterpart", async () => {
    const { db } = await import("@/db");
    const s = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const [kept] = await db
      .insert(s.vermogenAccounts)
      .values({ name: "Billetera", type: "betaalrekening", accountNumber: "4000000001" })
      .returning();
    try {
      const row = await bankAlertRow({ counterAccount: "4000000001" });
      expect(await runBackfill()).toBe(0);
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        id: row.id,
        transferPairId: null,
        isManualTransfer: false,
        counterAccount: "4000000001",
      });
      expect(stored.some((r) => r.source === "manual_counterpart")).toBe(false);
    } finally {
      await db.delete(s.vermogenAccounts).where(eq(s.vermogenAccounts.id, kept.id));
    }
  });
});
