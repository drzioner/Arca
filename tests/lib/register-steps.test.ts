import { describe, expect, it } from "vitest";
import { aboutYouValid, type AboutYou } from "@/app/register/steps/account-steps";

// The wizard's own validity rule for step 2 (About you). The birthday became optional
// (the API always accepted leaving it out), so only name and email gate the step here.
const filled: AboutYou = { firstName: "Sofía", lastName: "Pérez", email: "sofia@example.test", birthday: "" };

describe("aboutYouValid", () => {
  it("passes without a birthday", () => {
    expect(aboutYouValid(filled)).toBe(true);
  });

  it("still wants a real name and email", () => {
    expect(aboutYouValid({ ...filled, firstName: "  " })).toBe(false);
    expect(aboutYouValid({ ...filled, lastName: "" })).toBe(false);
    expect(aboutYouValid({ ...filled, email: "sofia@example" })).toBe(false);
    expect(aboutYouValid({ ...filled, email: "" })).toBe(false);
  });
});
