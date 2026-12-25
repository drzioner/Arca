// The About-you step validates itself: the browser's native bubbles are turned off and
// each field the user got wrong is marked aria-invalid for assistive tech.
import fs from "node:fs";
import { describe, expect, it } from "vitest";

describe("the About-you form", () => {
  const source = fs.readFileSync("src/app/register/steps/account-steps.tsx", "utf8");

  it("disables native validation so its own field errors show", () => {
    expect(source).toContain("noValidate");
  });

  it("marks the invalid fields aria-invalid", () => {
    expect(source).toContain("aria-invalid={firstNameMissing || undefined}");
    expect(source).toContain("aria-invalid={lastNameMissing || undefined}");
    expect(source).toContain("aria-invalid={emailError != null || emailInvalid || invalidEmail || emailMissing || undefined}");
  });
});
