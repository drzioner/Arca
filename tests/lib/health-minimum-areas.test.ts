import { describe, expect, it } from "vitest";
import { MIN_SCORED_AREAS, scoreFinancialHealth, type HealthMetrics } from "@/lib/financial-health";

const nothing = new Proxy({}, { get: () => null }) as HealthMetrics;

describe("a health score on thin data", () => {
  it("is not given when fewer than the minimum areas can be measured", () => {
    const result = scoreFinancialHealth(nothing);
    expect(result.categories.filter((c) => c.available).length).toBeLessThan(MIN_SCORED_AREAS);
    expect(result.score).toBeNull();
    expect(result.state).toBeNull();
  });
});
