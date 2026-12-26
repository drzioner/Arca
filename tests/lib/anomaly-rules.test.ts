import { describe, expect, it } from "vitest";
import {
  detectAnomalies,
  isValidAnomalyKey,
  type AnomalyRecurringItem,
  type AnomalyTransaction,
} from "@/lib/anomaly-rules";

const TODAY = "2026-12-25";

function tx(over: Partial<AnomalyTransaction> & { id: number; date: string; amount: number }): AnomalyTransaction {
  return {
    direction: "expense",
    correctedAmount: null,
    description: "Corner Market",
    customName: null,
    account: "ACC-1",
    accountName: "Checking",
    merchantId: null,
    merchantName: null,
    categoryId: 10,
    categoryName: "Groceries",
    recurringItemId: null,
    recurringName: null,
    recurringFriendlyName: null,
    isInternalTransfer: false,
    excludeFromReports: false,
    isReimbursement: false,
    isSplit: false,
    ...over,
  };
}

function rec(over: Partial<AnomalyRecurringItem> & { id: number; name: string }): AnomalyRecurringItem {
  return {
    friendlyName: null,
    type: "subscription",
    frequency: "monthly",
    amountMode: "fixed",
    active: true,
    paused: false,
    dismissed: false,
    ...over,
  };
}

describe("isValidAnomalyKey", () => {
  it("accepts exact rule keys and rejects malformed or mismatched ones", () => {
    expect(isValidAnomalyKey("doubleCharge:12:15", "doubleCharge")).toBe(true);
    expect(isValidAnomalyKey("unusualAmount:42", "unusualAmount")).toBe(true);
    expect(isValidAnomalyKey("recurringPriceRise:3:99", "recurringPriceRise")).toBe(true);
    expect(isValidAnomalyKey("doubleCharge:12:15", "unusualAmount")).toBe(false);
    expect(isValidAnomalyKey("doubleCharge:12", "doubleCharge")).toBe(false);
    expect(isValidAnomalyKey("unusualAmount:12:15", "unusualAmount")).toBe(false);
    expect(isValidAnomalyKey("unknown:1:2")).toBe(false);
    expect(isValidAnomalyKey("unusualAmount:abc")).toBe(false);
  });
});

describe("detectAnomalies", () => {
  it("returns empty on zero history", () => {
    expect(detectAnomalies({ today: TODAY, transactions: [], recurringItems: [] })).toEqual([]);
  });

  describe("possible double charge", () => {
    it("flags two matching expenses on the same account within 2 days", () => {
      const findings = detectAnomalies({
        today: TODAY,
        recurringItems: [],
        transactions: [
          tx({ id: 1, date: "2026-12-20", amount: 45, description: "Café Verde" }),
          tx({ id: 2, date: "2026-12-22", amount: 45, description: "CAFE-VERDE" }),
        ],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        key: "doubleCharge:1:2",
        kind: "doubleCharge",
        previousDate: "2026-12-20",
        date: "2026-12-22",
        amount: 45,
        transactionIds: [1, 2],
      });
      expect(findings[0].href).toContain("min=45");
      expect(findings[0].href).toContain("max=45");
    });

    it("ignores charges 3 days apart, on different accounts, different amounts, or different merchants", () => {
      const findings = detectAnomalies({
        today: TODAY,
        recurringItems: [],
        transactions: [
          tx({ id: 1, date: "2026-12-10", amount: 45, description: "Bakery" }),
          tx({ id: 2, date: "2026-12-13", amount: 45, description: "Bakery" }),
          tx({ id: 3, date: "2026-12-20", amount: 30, account: "ACC-1", description: "Bookshop" }),
          tx({ id: 4, date: "2026-12-20", amount: 30, account: "ACC-2", description: "Bookshop" }),
          tx({ id: 5, date: "2026-12-21", amount: 20, description: "Cinema" }),
          tx({ id: 6, date: "2026-12-21", amount: 25, description: "Cinema" }),
          tx({ id: 7, date: "2026-12-22", amount: 18, description: "Alpha" }),
          tx({ id: 8, date: "2026-12-22", amount: 18, description: "Beta" }),
        ],
      });
      expect(findings).toEqual([]);
    });

    it("excludes transfers, splits, reimbursements, excluded-from-reports, income, and old charges", () => {
      const findings = detectAnomalies({
        today: TODAY,
        recurringItems: [],
        transactions: [
          tx({ id: 1, date: "2026-12-20", amount: 50, description: "T1", isInternalTransfer: true }),
          tx({ id: 2, date: "2026-12-20", amount: 50, description: "T1", isInternalTransfer: true }),
          tx({ id: 3, date: "2026-12-20", amount: 50, description: "S1", isSplit: true }),
          tx({ id: 4, date: "2026-12-20", amount: 50, description: "S1", isSplit: true }),
          tx({ id: 5, date: "2026-12-20", amount: 50, description: "R1", isReimbursement: true }),
          tx({ id: 6, date: "2026-12-20", amount: 50, description: "R1", isReimbursement: true }),
          tx({ id: 7, date: "2026-12-20", amount: 50, description: "E1", excludeFromReports: true }),
          tx({ id: 8, date: "2026-12-20", amount: 50, description: "E1", excludeFromReports: true }),
          tx({ id: 9, date: "2026-12-20", amount: 50, description: "I1", direction: "income" }),
          tx({ id: 10, date: "2026-12-20", amount: 50, description: "I1", direction: "income" }),
          // Outside 30-day window.
          tx({ id: 11, date: "2026-11-01", amount: 50, description: "Old" }),
          tx({ id: 12, date: "2026-11-02", amount: 50, description: "Old" }),
        ],
      });
      expect(findings).toEqual([]);
    });

    it("excludes daily recurring items that legitimately repeat, but flags double-charged monthly subscriptions", () => {
      const items = [
        rec({ id: 1, name: "Transit Pass", frequency: "daily" }),
        rec({ id: 2, name: "StreamBox", frequency: "monthly" }),
      ];
      const findings = detectAnomalies({
        today: TODAY,
        recurringItems: items,
        transactions: [
          tx({ id: 1, date: "2026-12-20", amount: 5, description: "Transit", recurringItemId: 1 }),
          tx({ id: 2, date: "2026-12-21", amount: 5, description: "Transit", recurringItemId: 1 }),
          tx({ id: 3, date: "2026-12-20", amount: 15, description: "StreamBox", recurringItemId: 2 }),
          tx({ id: 4, date: "2026-12-21", amount: 15, description: "StreamBox", recurringItemId: 2 }),
        ],
      });
      expect(findings.map((f) => f.key)).toEqual(["doubleCharge:3:4"]);
    });

    it("omits raw amount bounds in href when corrected amounts match but raw amounts differ", () => {
      const findings = detectAnomalies({
        today: TODAY,
        recurringItems: [],
        transactions: [
          tx({ id: 1, date: "2026-12-20", amount: 100, correctedAmount: 50, description: "Shared Dinner" }),
          tx({ id: 2, date: "2026-12-20", amount: 50, correctedAmount: null, description: "Shared Dinner" }),
        ],
      });
      expect(findings).toHaveLength(1);
      expect(findings[0].href).not.toContain("min=");
    });

    it("hides dismissed findings", () => {
      const findings = detectAnomalies({
        today: TODAY,
        recurringItems: [],
        dismissedKeys: new Set(["doubleCharge:1:2"]),
        transactions: [
          tx({ id: 1, date: "2026-12-20", amount: 45, description: "Bistro" }),
          tx({ id: 2, date: "2026-12-21", amount: 45, description: "Bistro" }),
        ],
      });
      expect(findings).toEqual([]);
    });

    it("does not flag different-day pairs when repeats are habitual across 2+ prior months, but still flags a same-day pair", () => {
      const commuter = [
        tx({ id: 1, date: "2026-10-02", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 2, date: "2026-10-03", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 3, date: "2026-10-04", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 4, date: "2026-11-02", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 5, date: "2026-11-03", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 6, date: "2026-12-20", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 7, date: "2026-12-21", amount: 3.5, description: "Metro Fare" }),
      ];
      expect(detectAnomalies({ today: TODAY, recurringItems: [], transactions: commuter })).toEqual([]);

      // Adding a same-day duplicate still flags that same-day pair because same-day repeats are not habitual.
      const withSameDay = [
        ...commuter,
        tx({ id: 8, date: "2026-12-21", amount: 3.5, description: "Metro Fare" }),
      ];
      expect(detectAnomalies({ today: TODAY, recurringItems: [], transactions: withSameDay }).map((f) => f.key)).toEqual([
        "doubleCharge:7:8",
      ]);
    });

    it("does not build a habit from a single month or from the recent window under review", () => {
      const singleMonthHistory = [
        tx({ id: 1, date: "2026-11-02", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 2, date: "2026-11-03", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 3, date: "2026-11-04", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 4, date: "2026-11-05", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 5, date: "2026-12-20", amount: 3.5, description: "Metro Fare" }),
        tx({ id: 6, date: "2026-12-21", amount: 3.5, description: "Metro Fare" }),
      ];
      expect(detectAnomalies({ today: TODAY, recurringItems: [], transactions: singleMonthHistory }).map((f) => f.key)).toEqual([
        "doubleCharge:5:6",
      ]);

      // Retry loop of 4 identical charges inside the recent window must always be flagged.
      const retryLoop = [
        tx({ id: 10, date: "2026-12-20", amount: 19, description: "Cloud App" }),
        tx({ id: 11, date: "2026-12-20", amount: 19, description: "Cloud App" }),
        tx({ id: 12, date: "2026-12-20", amount: 19, description: "Cloud App" }),
        tx({ id: 13, date: "2026-12-20", amount: 19, description: "Cloud App" }),
      ];
      expect(detectAnomalies({ today: TODAY, recurringItems: [], transactions: retryLoop }).length).toBeGreaterThan(0);
    });

    it("does not flag usual same-day pairs across 2+ prior months, but flags a triple charge above the usual count", () => {
      const twiceDaily = [
        tx({ id: 1, date: "2026-10-02", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 2, date: "2026-10-02", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 3, date: "2026-10-03", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 4, date: "2026-10-03", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 5, date: "2026-11-02", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 6, date: "2026-11-02", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 7, date: "2026-12-20", amount: 3.5, description: "Bus Pass" }),
        tx({ id: 8, date: "2026-12-20", amount: 3.5, description: "Bus Pass" }),
      ];
      expect(detectAnomalies({ today: TODAY, recurringItems: [], transactions: twiceDaily })).toEqual([]);

      // A 3rd charge on a day where 2/day is usual must be flagged.
      const withTriple = [
        ...twiceDaily,
        tx({ id: 9, date: "2026-12-20", amount: 3.5, description: "Bus Pass" }),
      ];
      expect(detectAnomalies({ today: TODAY, recurringItems: [], transactions: withTriple }).map((f) => f.key)).toEqual([
        "doubleCharge:8:9",
      ]);
    });

    it("still flags consecutive charges when there is no habitual history (single 3-day burst)", () => {
      const burst = [
        tx({ id: 1, date: "2026-12-20", amount: 45, description: "New Cafe" }),
        tx({ id: 2, date: "2026-12-21", amount: 45, description: "New Cafe" }),
        tx({ id: 3, date: "2026-12-22", amount: 45, description: "New Cafe" }),
      ];
      const findings = detectAnomalies({ today: TODAY, recurringItems: [], transactions: burst });
      expect(findings.length).toBeGreaterThan(0);
    });
  });

  describe("unusual amount", () => {
    it("flags a merchant spike well above its median and the user's spending floor", () => {
      const transactions: AnomalyTransaction[] = [
        // Background spending sets median around 40 EUR.
        tx({ id: 1, date: "2026-09-01", amount: 40, merchantId: 1, merchantName: "Green Market" }),
        tx({ id: 2, date: "2026-09-15", amount: 45, merchantId: 1, merchantName: "Green Market" }),
        tx({ id: 3, date: "2026-10-01", amount: 42, merchantId: 1, merchantName: "Green Market" }),
        tx({ id: 4, date: "2026-10-15", amount: 38, merchantId: 1, merchantName: "Green Market" }),
        tx({ id: 5, date: "2026-12-20", amount: 130, merchantId: 1, merchantName: "Green Market" }),
      ];
      const findings = detectAnomalies({ today: TODAY, transactions, recurringItems: [] });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        key: "unusualAmount:5",
        kind: "unusualAmount",
        basis: "merchant",
        sampleCount: 4,
        referenceAmount: 41,
        amount: 130,
      });
    });

    it("ignores an amount already paid there before, however far from the median", () => {
      const transactions = [40, 45, 42, 38, 150].map((amount, i) =>
        tx({ id: i + 1, date: `2026-0${i + 4}-01`, amount, merchantId: 1, merchantName: "Green Market" }),
      );
      transactions.push(tx({ id: 6, date: "2026-12-20", amount: 150, merchantId: 1, merchantName: "Green Market" }));
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: [] })).toEqual([]);
    });

    it("ignores less than three times the usual amount", () => {
      const transactions = [40, 45, 42, 38].map((amount, i) =>
        tx({ id: i + 1, date: `2026-0${i + 4}-01`, amount, merchantId: 1, merchantName: "Green Market" }),
      );
      transactions.push(tx({ id: 5, date: "2026-12-20", amount: 120, merchantId: 1, merchantName: "Green Market" }));
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: [] })).toEqual([]);
    });

    it("falls back to category history when the merchant has fewer than 4 past samples", () => {
      const transactions: AnomalyTransaction[] = [
        tx({ id: 1, date: "2026-09-01", amount: 30, merchantId: 1, merchantName: "Shop A", categoryId: 7, categoryName: "Dining" }),
        tx({ id: 2, date: "2026-09-10", amount: 35, merchantId: 2, merchantName: "Shop B", categoryId: 7, categoryName: "Dining" }),
        tx({ id: 3, date: "2026-10-01", amount: 32, merchantId: 3, merchantName: "Shop C", categoryId: 7, categoryName: "Dining" }),
        tx({ id: 4, date: "2026-10-10", amount: 28, merchantId: 4, merchantName: "Shop D", categoryId: 7, categoryName: "Dining" }),
        tx({ id: 5, date: "2026-12-20", amount: 95, merchantId: 5, merchantName: "New Bistro", categoryId: 7, categoryName: "Dining" }),
      ];
      const findings = detectAnomalies({ today: TODAY, transactions, recurringItems: [] });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        key: "unusualAmount:5",
        basis: "category",
        categoryName: "Dining",
      });
    });

    it("does not trigger with fewer than 4 past samples", () => {
      const transactions: AnomalyTransaction[] = [
        tx({ id: 1, date: "2026-10-01", amount: 30, merchantId: 1, merchantName: "Shop A", categoryId: 9 }),
        tx({ id: 2, date: "2026-10-10", amount: 30, merchantId: 1, merchantName: "Shop A", categoryId: 9 }),
        tx({ id: 3, date: "2026-11-01", amount: 30, merchantId: 1, merchantName: "Shop A", categoryId: 9 }),
        tx({ id: 4, date: "2026-12-20", amount: 200, merchantId: 1, merchantName: "Shop A", categoryId: 9 }),
      ];
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: [] })).toEqual([]);
    });

    it("scales the floor to the user's own spending so small purchases never trigger in EUR or COP", () => {
      const eur = [
        // Coffees are tiny relative to the user's median expense (~€45).
        tx({ id: 1, date: "2026-09-01", amount: 3.5, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 2, date: "2026-09-05", amount: 3.5, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 3, date: "2026-09-10", amount: 4, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 4, date: "2026-09-15", amount: 4, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 5, date: "2026-12-20", amount: 15, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 6, date: "2026-10-01", amount: 80, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 7, date: "2026-10-15", amount: 90, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 8, date: "2026-11-01", amount: 85, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 9, date: "2026-11-15", amount: 95, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 10, date: "2026-11-20", amount: 100, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 11, date: "2026-11-25", amount: 110, merchantId: 2, merchantName: "Market", categoryId: 3 }),
      ];
      expect(detectAnomalies({ today: TODAY, transactions: eur, recurringItems: [] })).toEqual([]);

      // Same scenario in COP (thousands/hundreds of thousands): small coffee ignored, big grocery spike caught.
      const cop = [
        tx({ id: 1, date: "2026-09-01", amount: 6_000, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 2, date: "2026-09-05", amount: 6_500, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 3, date: "2026-09-10", amount: 6_000, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 4, date: "2026-09-15", amount: 6_500, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 5, date: "2026-12-20", amount: 25_000, merchantId: 1, merchantName: "Bean Bar", categoryId: 2 }),
        tx({ id: 6, date: "2026-10-01", amount: 180_000, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 7, date: "2026-10-15", amount: 190_000, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 8, date: "2026-11-01", amount: 185_000, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 9, date: "2026-11-15", amount: 175_000, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 10, date: "2026-11-20", amount: 180_000, merchantId: 2, merchantName: "Market", categoryId: 3 }),
        tx({ id: 11, date: "2026-12-21", amount: 560_000, merchantId: 2, merchantName: "Market", categoryId: 3 }),
      ];
      const copFindings = detectAnomalies({ today: TODAY, transactions: cop, recurringItems: [] });
      expect(copFindings.map((f) => f.key)).toEqual(["unusualAmount:11"]);
    });

    it("suppresses unusualAmount when the same transaction is already reported as a recurring price rise", () => {
      const items = [rec({ id: 5, name: "Cloud Drive" })];
      const transactions = [
        tx({ id: 1, date: "2026-08-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 2, date: "2026-09-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 3, date: "2026-10-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 4, date: "2026-11-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 5, date: "2026-12-10", amount: 60, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
      ];
      const findings = detectAnomalies({ today: TODAY, transactions, recurringItems: items });
      expect(findings.map((f) => f.kind)).toEqual(["recurringPriceRise"]);
    });

    it("respects volatile history (high MAD) instead of false-positiving", () => {
      const transactions = [
        tx({ id: 1, date: "2026-08-01", amount: 40, merchantId: 1, merchantName: "Travel" }),
        tx({ id: 2, date: "2026-09-01", amount: 120, merchantId: 1, merchantName: "Travel" }),
        tx({ id: 3, date: "2026-10-01", amount: 60, merchantId: 1, merchantName: "Travel" }),
        tx({ id: 4, date: "2026-11-01", amount: 100, merchantId: 1, merchantName: "Travel" }),
        tx({ id: 5, date: "2026-12-20", amount: 180, merchantId: 1, merchantName: "Travel" }),
      ];
      // median=80, MAD=30, 3.5*1.4826*30 = 155.7 -> needs >= 235.7.
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: [] })).toEqual([]);
    });

    it("uses the user's net share for reimbursed expenses in net shared-cost mode", () => {
      const transactions = [
        tx({ id: 1, date: "2026-09-01", amount: 40, merchantId: 1, merchantName: "Corner Bistro" }),
        tx({ id: 2, date: "2026-09-15", amount: 42, merchantId: 1, merchantName: "Corner Bistro" }),
        tx({ id: 3, date: "2026-10-01", amount: 38, merchantId: 1, merchantName: "Corner Bistro" }),
        tx({ id: 4, date: "2026-10-15", amount: 40, merchantId: 1, merchantName: "Corner Bistro" }),
        // Group dinner of 160 with 120 reimbursed => net share is 40.
        tx({ id: 5, date: "2026-12-20", amount: 160, reimbursedAmount: 120, merchantId: 1, merchantName: "Corner Bistro" }),
      ];
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: [], netReimbursements: true })).toEqual([]);
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: [], netReimbursements: false }).map((f) => f.key)).toEqual([
        "unusualAmount:5",
      ]);
    });

    it("never raises unusualAmount for charges of a fixed recurring item even after the price rise is dismissed", () => {
      const items = [rec({ id: 5, name: "Cloud Drive", amountMode: "fixed" })];
      const transactions = [
        tx({ id: 1, date: "2026-07-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 2, date: "2026-08-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 3, date: "2026-09-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 4, date: "2026-10-10", amount: 20, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 5, date: "2026-11-28", amount: 60, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
        tx({ id: 6, date: "2026-12-20", amount: 60, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
      ];
      // Dismissing the price rise must suppress BOTH charges in the new plateau (and any later month).
      const afterDismiss = detectAnomalies({
        today: TODAY,
        transactions,
        recurringItems: items,
        dismissedKeys: new Set(["recurringPriceRise:5:5"]),
      });
      expect(afterDismiss).toEqual([]);

      // Even after the rise started outside the 30-day window, later charges at the new price stay quiet.
      const later = [
        ...transactions,
        tx({ id: 7, date: "2027-01-20", amount: 60, recurringItemId: 5, merchantId: 1, merchantName: "Cloud Drive" }),
      ];
      expect(detectAnomalies({ today: "2027-01-25", transactions: later, recurringItems: items })).toEqual([]);
    });
  });

  describe("recurring price rise", () => {
    it("flags a fixed recurring subscription whose latest charge jumped at least 5%", () => {
      const items = [rec({ id: 7, name: "Music Plus" })];
      const transactions = [
        tx({ id: 1, date: "2026-09-15", amount: 10, recurringItemId: 7 }),
        tx({ id: 2, date: "2026-10-15", amount: 10, recurringItemId: 7 }),
        tx({ id: 3, date: "2026-11-15", amount: 10, recurringItemId: 7 }),
        tx({ id: 4, date: "2026-12-15", amount: 12, recurringItemId: 7 }),
      ];
      const findings = detectAnomalies({ today: TODAY, transactions, recurringItems: items });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        key: "recurringPriceRise:7:4",
        kind: "recurringPriceRise",
        name: "Music Plus",
        referenceAmount: 10,
        amount: 12,
        pct: 20,
      });
    });

    it("keeps the same key on the second charge at the new price, lists all plateau charges, and links to the latest", () => {
      const items = [rec({ id: 7, name: "Music Plus" })];
      const transactions = [
        tx({ id: 1, date: "2026-09-28", amount: 10, recurringItemId: 7 }),
        tx({ id: 2, date: "2026-10-28", amount: 10, recurringItemId: 7 }),
        tx({ id: 3, date: "2026-11-28", amount: 12, recurringItemId: 7 }),
        tx({ id: 4, date: "2026-12-20", amount: 12, recurringItemId: 7 }),
      ];
      const first = detectAnomalies({ today: TODAY, transactions, recurringItems: items });
      expect(first.map((f) => f.key)).toEqual(["recurringPriceRise:7:3"]);
      expect(first[0].transactionIds).toEqual([3, 4]);
      expect(first[0].href).toContain("from=2026-12-20");
      expect(first[0].href).toContain("to=2026-12-20");
      const afterDismiss = detectAnomalies({
        today: TODAY,
        transactions,
        recurringItems: items,
        dismissedKeys: new Set(["recurringPriceRise:7:3"]),
      });
      expect(afterDismiss).toEqual([]);
    });

    it("detects a yearly recurring price rise with only 1 previous charge", () => {
      const items = [rec({ id: 11, name: "Annual Suite", frequency: "yearly", amountMode: "fixed" })];
      const transactions = [
        tx({ id: 1, date: "2025-12-10", amount: 100, recurringItemId: 11 }),
        tx({ id: 2, date: "2026-12-10", amount: 120, recurringItemId: 11 }),
      ];
      const findings = detectAnomalies({ today: TODAY, transactions, recurringItems: items });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        key: "recurringPriceRise:11:2",
        kind: "recurringPriceRise",
        referenceAmount: 100,
        amount: 120,
        pct: 20,
        transactionIds: [2],
      });
    });

    it("ignores variable bills, small increases under 5%, and restarts after a long cancellation gap", () => {
      const items = [
        rec({ id: 1, name: "Electric", amountMode: "variable" }),
        rec({ id: 2, name: "News", amountMode: "fixed" }),
        rec({ id: 3, name: "Gym", amountMode: "fixed" }),
      ];
      const transactions = [
        // Variable bill: ignored
        tx({ id: 1, date: "2026-10-05", amount: 40, description: "Electric", categoryId: 1, recurringItemId: 1 }),
        tx({ id: 2, date: "2026-11-05", amount: 40, description: "Electric", categoryId: 1, recurringItemId: 1 }),
        tx({ id: 3, date: "2026-12-05", amount: 48, description: "Electric", categoryId: 1, recurringItemId: 1 }),
        // Under 5% rise: ignored
        tx({ id: 4, date: "2026-10-05", amount: 100, description: "News", categoryId: 2, recurringItemId: 2 }),
        tx({ id: 5, date: "2026-11-05", amount: 100, description: "News", categoryId: 2, recurringItemId: 2 }),
        tx({ id: 6, date: "2026-12-05", amount: 104, description: "News", categoryId: 2, recurringItemId: 2 }),
        // Cancelled for > 76 days then restarted at higher price: new run, not a rise
        tx({ id: 7, date: "2026-06-05", amount: 25, description: "Gym", categoryId: 3, recurringItemId: 3 }),
        tx({ id: 8, date: "2026-07-05", amount: 25, description: "Gym", categoryId: 3, recurringItemId: 3 }),
        tx({ id: 9, date: "2026-12-05", amount: 35, description: "Gym", categoryId: 3, recurringItemId: 3 }),
      ];
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: items })).toEqual([]);
    });

    it("ignores rises that began before the 30-day window", () => {
      const items = [rec({ id: 9, name: "Storage" })];
      const transactions = [
        tx({ id: 1, date: "2026-08-10", amount: 10, recurringItemId: 9 }),
        tx({ id: 2, date: "2026-09-10", amount: 10, recurringItemId: 9 }),
        tx({ id: 3, date: "2026-10-10", amount: 15, recurringItemId: 9 }),
        tx({ id: 4, date: "2026-11-10", amount: 15, recurringItemId: 9 }),
        tx({ id: 5, date: "2026-12-10", amount: 15, recurringItemId: 9 }),
      ];
      expect(detectAnomalies({ today: TODAY, transactions, recurringItems: items })).toEqual([]);
    });
  });
});
