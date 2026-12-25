// Finishing onboarding must not leave the wizard when /api/onboarding/finish fails, and
// the hand-off to "/" has to load the app's full message set (a full page navigation)
// instead of reusing the wizard-only messages the client layout already holds.
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

describe("the finish request", () => {
  it("reports a failed response or a network error as a failure", async () => {
    const { finishOnboarding } = await import("@/lib/onboarding-finish");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
    expect(await finishOnboarding()).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await finishOnboarding()).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"ok":true}', { status: 200 })));
    expect(await finishOnboarding()).toBe(true);
  });

  it("shows the generic error on the finish step when it fails", () => {
    const source = fs.readFileSync("src/app/register/onboarding-wizard.tsx", "utf8");
    expect(source).toContain("if (!(await finishOnboarding()))");
    expect(source).toContain('setError(t("genericError"))');
    expect(source).toContain("{error && <StepNotice>{error}</StepNotice>}");
  });
});

describe("the finish transition overlay", () => {
  it("uses a full page navigation so the destination gets every message", () => {
    const source = fs.readFileSync("src/components/finish-transition-overlay.tsx", "utf8");
    expect(source).toContain('window.location.assign("/")');
    expect(source).not.toContain("router.push");
    expect(source).not.toContain("router.refresh");
  });
});
