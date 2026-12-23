// The progress caption counts the steps of the flow the user is walking, so an invited
// member sees "of 7", not "of 12".
import fs from "node:fs";
import { describe, expect, it } from "vitest";

describe("the onboarding progress bar", () => {
  it("uses the filtered step count of the current flow", () => {
    const wizard = fs.readFileSync("src/app/register/onboarding-wizard.tsx", "utf8");
    expect(wizard).toContain("total={steps.length}");
    expect(wizard).not.toContain("total={STEPS.length}");
  });
});
