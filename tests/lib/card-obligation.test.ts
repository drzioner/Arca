// Credit-card statement and due-date helpers, pinned to real calendar edges.
import { describe, expect, it } from "vitest";
import { cardDueDatesBetween, cardPaymentDue, lastStatementDate, nextCardDueDate } from "@/lib/card-obligation";

describe("credit-card dates", () => {
  it("finds the latest statement day on or before today, clamping short months", () => {
    expect(lastStatementDate("2026-12-24", 20)).toBe("2026-12-20");
    expect(lastStatementDate("2026-12-24", 28)).toBe("2026-11-28");
    expect(lastStatementDate("2026-03-01", 31)).toBe("2026-02-28");
    expect(lastStatementDate("2028-03-01", 31)).toBe("2028-02-29");
    expect(lastStatementDate("2026-12-24", null)).toBeNull();
  });

  it("finds the next payment due date on or after today", () => {
    expect(nextCardDueDate("2026-12-24", 28)).toBe("2026-12-28");
    expect(nextCardDueDate("2026-12-24", 5)).toBe("2027-01-05");
    expect(nextCardDueDate("2026-12-28", 28)).toBe("2026-12-28");
    expect(nextCardDueDate("2026-12-31", 31)).toBe("2026-12-31");
    expect(nextCardDueDate("2026-12-31", 30)).toBe("2027-01-30");
    expect(nextCardDueDate("2026-12-24", null)).toBeNull();
  });

  it("lists due dates inside a financial month range, clamping to the month length", () => {
    expect(cardDueDatesBetween("2026-12-01", "2026-12-31", 31)).toEqual(["2026-12-31"]);
    expect(cardDueDatesBetween("2027-02-01", "2027-02-28", 31)).toEqual(["2027-02-28"]);
    expect(cardDueDatesBetween("2026-12-24", "2027-01-22", 28)).toEqual(["2026-12-28"]);
    expect(cardDueDatesBetween("2027-02-23", "2027-03-22", 5)).toEqual(["2027-03-05"]);
  });

  it("never takes the payment below zero", () => {
    expect(cardPaymentDue(600_000, 200_000)).toBe(400_000);
    expect(cardPaymentDue(600_000, 600_000)).toBe(0);
    expect(cardPaymentDue(600_000, 999_000)).toBe(0);
    expect(cardPaymentDue(0, 0)).toBe(0);
  });
});
