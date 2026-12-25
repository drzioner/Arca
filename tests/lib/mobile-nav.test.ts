// Every destination the desktop app reaches must be reachable on a phone too. The
// single source is nav-config.ts: NAV_ITEMS (the tab bar), PLAN_ITEMS and the
// Insights tabs (their segmented rows) and SECONDARY_DESTINATIONS (sidebar rows a
// phone reaches from the search overlay's shortcuts, PHONE_SHORTCUTS). Add a
// destination to the sidebar without a phone entry and this file fails — the
// "Mi nómina was missing on mobile" bug.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { INSIGHTS_TABS } from "@/app/reports/reports-tabs";
import { NAV_ITEMS, PHONE_SHORTCUTS, PLAN_ITEMS, SECONDARY_DESTINATIONS } from "@/components/shell/nav-config";

const messages = JSON.parse(fs.readFileSync("messages/es.json", "utf8")) as {
  globalSearch: { actions: Record<string, string> };
};

// The phone surfaces, as the code that renders them: the tab bar maps NAV_ITEMS in
// the shell; the segmented rows map their own item lists on the Plan/Insights pages.
const APP_SHELL = fs.readFileSync("src/components/shell/app-shell.tsx", "utf8");
const PLAN_SWITCH = fs.readFileSync("src/components/shell/plan-switch.tsx", "utf8");
const REPORTS_TABS = fs.readFileSync("src/app/reports/reports-tabs.tsx", "utf8");

describe("every desktop destination has a phone entry", () => {
  it("the shell maps NAV_ITEMS in the phone tab bar; Plan and Insights map their rows", () => {
    expect(APP_SHELL).toContain("NAV_ITEMS.map");
    expect(PLAN_SWITCH).toContain("PLAN_ITEMS.map");
    expect(REPORTS_TABS).toContain("INSIGHTS_TABS.map");
  });

  it("payslips are one visible tap away on a phone or tablet, not only in the search", () => {
    const home = fs.readFileSync("src/app/page.tsx", "utf8");
    expect(home).toMatch(/<nav [^>]*lg:hidden[^>]*>\s*<Link href="\/payslips"/);
  });

  it("Cierre de mes is one visible tap away on a phone or tablet too", () => {
    const home = fs.readFileSync("src/app/page.tsx", "utf8");
    expect(home).toMatch(/<nav [^>]*lg:hidden[^>]*>[\s\S]*<Link href="\/month-close"/);
  });

  it("the search shortcuts cover every secondary destination", () => {
    const shortcutHrefs = PHONE_SHORTCUTS.map((s) => s.href);
    for (const { href } of SECONDARY_DESTINATIONS) {
      expect(shortcutHrefs, `${href} is not in PHONE_SHORTCUTS`).toContain(href);
    }
  });

  it.each(SECONDARY_DESTINATIONS.map((d) => [d.key, d.href] as const))("%s has a translated shortcut", (key, href) => {
    const shortcut = PHONE_SHORTCUTS.find((s) => s.href === href);
    expect(shortcut?.key).toBe(key);
    expect(messages.globalSearch.actions[key], `globalSearch.actions.${key} missing in es.json`).toBeTruthy();
  });

  it("every destination href is unique, so no surface lies about where it goes", () => {
    const hrefs = [...NAV_ITEMS, ...PLAN_ITEMS, ...SECONDARY_DESTINATIONS, ...INSIGHTS_TABS.map((id) => `/reports?tab=${id}`)].map((h) => h);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("every destination is a real route", () => {
    for (const href of [...NAV_ITEMS, ...PLAN_ITEMS, ...SECONDARY_DESTINATIONS].map((d) => d.href)) {
      const route = href.split("?")[0];
      const page = fs.readFileSync(`src/app${route === "/" ? "" : route}/page.tsx`, "utf8");
      expect(page, `${href} has no page`).toContain("export default");
    }
  });
});
