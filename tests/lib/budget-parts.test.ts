// The four parts of the budget (src/lib/budget-parts.ts): reading and checking a
// strategy, when a part is over its share, and what a month's plan comes to per part.
import { describe, expect, it } from "vitest";
import { isCompleteStrategy, isOverShare, parseBudgetStrategy, plannedByPart, toBudgetPart } from "@/lib/budget-parts";

describe("the strategy", () => {
  it("reads one from before commitments with commitments at 0", () => {
    expect(parseBudgetStrategy('{"nodig":60,"willen":25,"sparen":15}')).toEqual({ nodig: 60, schulden: 0, willen: 25, sparen: 15 });
  });

  it("reads nothing from a value that isn't four finite numbers", () => {
    for (const raw of [null, "", "nope", "null", "[]", '{"nodig":"60","willen":25,"sparen":15}', '{"nodig":1e999,"schulden":0,"willen":0,"sparen":0}']) {
      expect(parseBudgetStrategy(raw), String(raw)).toBeNull();
    }
  });

  it("is complete with whole percentages from 0 that add up to 100", () => {
    const s = { nodig: 50, schulden: 10, willen: 30, sparen: 10 };
    expect(isCompleteStrategy(s)).toBe(true);
    expect(isCompleteStrategy({ ...s, nodig: 51 })).toBe(false);
    expect(isCompleteStrategy({ ...s, nodig: 50.5, sparen: 9.5 })).toBe(false);
    expect(isCompleteStrategy({ ...s, nodig: 70, schulden: -10 })).toBe(false);
  });
});

describe("toBudgetPart", () => {
  it("takes the stored keys and the English names, null for nothing, undefined for the rest", () => {
    expect(["schulden", "Commitments", " needs "].map(toBudgetPart)).toEqual(["schulden", "schulden", "nodig"]);
    expect([null, undefined, ""].map(toBudgetPart)).toEqual([null, null, null]);
    expect(["luxury", 3, {}].map(toBudgetPart)).toEqual([undefined, undefined, undefined]);
  });
});

describe("isOverShare", () => {
  it("judges the whole percentage the pages show", () => {
    expect(isOverShare("nodig", 50.4, 50)).toBe(false);
    expect(isOverShare("nodig", 50.5, 50)).toBe(true);
    expect(isOverShare("sparen", 90, 10)).toBe(false);
    expect(isOverShare("schulden", 20, 0)).toBe(false);
    expect(isOverShare("schulden", 20, 10)).toBe(true);
  });
});

describe("plannedByPart", () => {
  const debt = (amount: number, budgetId: number | null = null) => ({ part: "schulden", amount, budgetId });

  it("counts a bill paid from a category budget once", () => {
    const budgets = [{ id: 1, part: "schulden", amount: 500 }];
    expect(plannedByPart([debt(300, 1)], budgets, 0).schulden).toBe(500);
    // More bills than budget: what they cost.
    expect(plannedByPart([debt(700, 1)], budgets, 0).schulden).toBe(700);
    // A bill outside the budget comes on top.
    expect(plannedByPart([debt(300)], budgets, 0).schulden).toBe(800);
  });

  it("keeps a bill in its own part when a budget of another part pays it", () => {
    const plan = plannedByPart([debt(300, 1)], [{ id: 1, part: "nodig", amount: 500 }], 0);
    expect(plan).toEqual({ nodig: 200, schulden: 300, willen: 0, sparen: 0 });
  });

  it("counts debts no bill pays, from what the commitment budgets leave", () => {
    expect(plannedByPart([], [], 200).schulden).toBe(200);
    expect(plannedByPart([debt(300, 1)], [{ id: 1, part: "schulden", amount: 500 }], 200).schulden).toBe(500);
    expect(plannedByPart([debt(300, 1)], [{ id: 1, part: "schulden", amount: 500 }], 350).schulden).toBe(650);
  });
});
