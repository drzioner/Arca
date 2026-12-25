// A payment that arrived ahead of its day is not announced again.
import { describe, expect, it } from "vitest";
import { nextOccurrence, skipSettled } from "@/lib/recurring-occurrence";

const salary = { frequency: "monthly", dueDay: 30, startDate: "2026-11-30", endDate: null, type: "income" };

describe("skipSettled", () => {
  const due = nextOccurrence(salary, "2026-12-24")!;

  it("moves past the date an early salary settled", () => {
    expect(due).toBe("2026-12-30");
    expect(skipSettled(salary, due, "2026-12-23")).toBe("2027-01-30");
  });

  it("keeps the date when the latest payment belongs to the previous period", () => {
    expect(skipSettled(salary, due, "2026-11-30")).toBe(due);
    expect(skipSettled(salary, due, null)).toBe(due);
  });
});
