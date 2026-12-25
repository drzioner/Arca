import { describe, expect, it } from "vitest";
import { previewNextMonth } from "@/lib/upcoming-plan";

// An instalment paid before its month starts has already left the account.
describe("next month with something paid ahead", () => {
  const bill = (id: number, amount: number, paid: boolean, isIncome = false) =>
    ({ id, name: `Recibo ${id}`, amount, paid, isIncome, skipped: false, dueDate: "2027-01-07", part: null, parts: null }) as never;

  it("shows it in the month's total and leaves it out of what is still to pay", () => {
    const preview = previewNextMonth([], [bill(1, 2_000_000, true), bill(2, 400_000, false), bill(3, 10_000_000, false, true)]);
    expect(preview.bills).toBe(2_400_000);
    expect(preview.stillToPay).toBe(400_000);
    expect(preview.stillToReceive).toBe(10_000_000);
  });
});
