import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, "../../src/app", file), "utf8");

describe("payslip detail cards", () => {
  it.each(["payslips/payslips-view.tsx", "payslips/historia/historia-view.tsx"])(
    "%s splits its figures by the card's width, not the viewport's",
    (file) => {
      expect(read(file)).not.toContain("text-sm sm:grid-cols-2");
      expect(read(file)).toContain("repeat(auto-fill,minmax(min(100%,14rem),1fr))");
    },
  );
});

describe("payslip actions on phone and tablet", () => {
  it("keeps the upload label and names every icon-only action", () => {
    const view = read("payslips/payslips-view.tsx");
    expect(view).not.toContain('<span className="max-lg:hidden">{uploading');
    for (const key of ["history.link", "fixEmployer", "manual"]) {
      expect(view).toContain(`aria-label={t("${key}")}`);
    }
  });
});

describe("month close", () => {
  it("splits its fields by the card's width, not the viewport's", () => {
    expect(read("month-close/month-close-view.tsx")).not.toContain("sm:grid-cols-");
  });
});
