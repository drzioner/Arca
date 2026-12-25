// Structure of the household payslip views: no per-payslip share toggle, a person
// selector with an explicit Hogar sum option, and no privacy text that says a payslip
// or its file is visible only to its owner.
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const page = fs.readFileSync("src/app/payslips/page.tsx", "utf8");
const view = fs.readFileSync("src/app/payslips/payslips-view.tsx", "utf8");
const history = fs.readFileSync("src/app/payslips/historia/historia-view.tsx", "utf8");
const select = fs.readFileSync("src/app/payslips/person-select.tsx", "utf8");
const es = JSON.parse(fs.readFileSync("messages/es.json", "utf8")) as {
  payroll: { people: { label: string; household: string }; files: { warning: string } };
};

describe("household payslip views", () => {
  it("removes the per-payslip share toggle from both views", () => {
    expect(view).not.toContain("toggleShare");
    expect(view).not.toContain("shareLabel");
    expect(view).not.toContain("onShare");
    expect(view).not.toContain('t("private")');
    expect(history).not.toContain("sharedBy");
    expect(view).toContain("ownedBy");
  });

  it("offers the person selector with an explicit Hogar sum only when there is a choice", () => {
    expect(select).toContain("<select");
    expect(select).toContain("member.name");
    expect(select).toContain("t(\"household\")");
    expect(view).toContain("showSelector && <PayslipPersonSelect");
    expect(history).toContain("showSelector && <PayslipPersonSelect");
    expect(page).toContain("buildPayslipViewSelection");
    expect(es.payroll.people.household).toContain("Hogar");
    expect(es.payroll.people.household).toContain("suma");
  });

  it("does not say payslips or original files are private", () => {
    expect(es.payroll.files.warning).not.toContain("Solo tú");
    expect(es.payroll.files.warning).toContain("todo el hogar");
  });
});
