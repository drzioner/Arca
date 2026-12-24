import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
const { instalmentsStillDue, unpaidOfStatement } = await import("@/lib/card-statement-left");

describe("what is left of a statement", () => {
  it("is nothing when today's debt is all newer spending", () => {
    // Paid in full outside the records: 174 owed, 452 bought after the cut.
    expect(unpaidOfStatement(4_000, 174, 452)).toBe(0);
    expect(unpaidOfStatement(4_000, 1_000, 300)).toBe(700);
    expect(unpaidOfStatement(4_000, null, 300)).toBe(4_000);
  });

  it("keeps only the instalments that fit in it", () => {
    const future = [{ month: "2027-02", amount: 300 }, { month: "2027-03", amount: 300 }];
    expect(instalmentsStillDue(future, 0)).toEqual([]);
    expect(instalmentsStillDue(future, 450)).toEqual([{ month: "2027-02", amount: 300 }, { month: "2027-03", amount: 150 }]);
  });
});
