import { describe, expect, it } from "vitest";
import { occurrencesBetween, nextOccurrence } from "@/lib/recurring-occurrence";
import { toMonthly } from "@/lib/format";

const prima = { frequency: "semiannual", type: "income", startDate: "2026-06-30" };

describe("semiannual items", () => {
  it("falls every six months from the start date, clamping short months", () => {
    expect(occurrencesBetween(prima, "2027-01-01", "2028-01-01")).toEqual(["2027-06-30", "2027-12-30"]);
    expect(nextOccurrence({ frequency: "semiannual", type: "income", startDate: "2026-08-31" }, "2026-09-01")).toBe("2027-02-28");
  });

  it("counts a sixth of the amount per month", () => {
    expect(toMonthly(6_000_000, "semiannual")).toBe(1_000_000);
  });
});
