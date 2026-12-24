// Structure of the Cierre de mes screen: the previous month is the default, the layout
// keeps one responsive grid for phones, tablets and desktops, and money figures sit in
// block fit-containers so no amount can collapse to zero width.
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const page = fs.readFileSync("src/app/month-close/page.tsx", "utf8");
const view = fs.readFileSync("src/app/month-close/month-close-view.tsx", "utf8");
const es = JSON.parse(fs.readFileSync("messages/es.json", "utf8")) as {
  monthClose: { locked: string; status: { closeWithOpen: string; notEnded: string } };
};

describe("Cierre de mes screen", () => {
  it("defaults to the previous financial month and reads ?month=", () => {
    expect(page).toContain("offsetFinancialMonth(current, -1)");
    expect(page).toContain("sp.month");
  });

  it("uses the Clear responsive grid and stacks on a 390px phone", () => {
    expect(view).toContain("lg:grid-cols-2 xl:grid-cols-3");
    expect(view).toContain("px-4");
    expect(view).toContain("lg:px-8");
    // Columns inside a card follow its width (auto-fit), never the viewport.
    expect(view).toContain("repeat(auto-fit,minmax(min(100%,9rem),1fr))");
    expect(view).toContain("lg:col-span-2");
  });

  it("keeps money figures fitted inside block containers only", () => {
    expect(view).toMatch(/<div className="fit-container/);
    expect(view).not.toMatch(/<(span|p)[^>]*fit-container/);
    expect(view).toContain('className="fit-container block');
  });

  it("asks for confirmation listing pending items and shows the Spanish closed-month message", () => {
    expect(view).toContain('t("status.closeWithOpen"');
    expect(view).toContain("openItems");
    expect(es.monthClose.locked).toBe("Ese mes está cerrado. Reábrelo en Cierre de mes.");
    expect(es.monthClose.status.closeWithOpen).toContain("{items}");
  });

  it("disables closing an unfinished month and explains from which day it can close", () => {
    expect(view).toContain("const ended = data.to !== \"\" && data.to < today;");
    expect(view).toContain("disabled={busy !== null || !ended}");
    expect(view).toContain('t("status.notEnded"');
    expect(es.monthClose.status.notEnded).toBe("Podrás cerrarlo cuando termine, desde el {date}.");
  });
});
