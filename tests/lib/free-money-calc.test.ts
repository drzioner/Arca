import { describe, expect, it } from "vitest";
import { computeFreeBreakdown, type FreeCategoryInput } from "@/lib/free-money-calc";

const cat = (over: Partial<FreeCategoryInput> = {}): FreeCategoryInput => ({
  categoryId: 1,
  categoryName: "Servicios",
  parentCategoryId: null,
  icon: null,
  color: null,
  nonRecurring: 100_000,
  recurring: 0,
  pendingBills: 80_000,
  defaultBudget: 150_000,
  monthBudget: null,
  avg3: 0,
  ...over,
});

describe("computeFreeBreakdown", () => {
  it("reserves left + pending when recurring bills do not count toward the category", () => {
    const result = computeFreeBreakdown({
      categories: [cat()],
      accounts: 1_000_000,
      bills: 80_000,
      hasOverall: false,
      recurringMode: "exclude",
    });
    // Limit 150.000 - non-recurring spent 100.000 = 50.000 left, plus the pending
    // bill 80.000 reserved outside the category budget.
    expect(result.categories[0]).toMatchObject({ left: 50_000, pendingBills: 80_000, reserve: 130_000 });
    expect(result.categoryExtra).toBe(50_000);
    expect(result.amount).toBe(1_000_000 - 80_000 - 50_000);
  });

  it("keeps max(left, pending) when recurring bills count toward the category", () => {
    const result = computeFreeBreakdown({
      categories: [cat()],
      accounts: 1_000_000,
      bills: 80_000,
      hasOverall: false,
      recurringMode: "always",
    });
    expect(result.categories[0]).toMatchObject({ left: 50_000, pendingBills: 80_000, reserve: 80_000 });
    expect(result.amount).toBe(1_000_000 - 80_000);
  });
});
