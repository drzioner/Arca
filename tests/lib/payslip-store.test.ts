// The payroll store against a real, throwaway database (tests/setup.ts): save and
// replace on the same period (only with the user's confirmation), the household's
// sharing rule (private by default, only the owner can share, edit or delete), and the
// page's view data — the month series and the year-to-date totals.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

beforeAll(() => migrateTestDb());
afterAll(() => removeTestDb());

import { db } from "@/db";
import { users } from "@/db/schema";
import { normalizePayslipInput, savePayslip, listPayslipsForUser, setPayslipShared, setEmployerForUser, deletePayslip, buildPayslipsView, buildPayslipViewSelection, findAttachablePayslip } from "@/lib/payslip-store";

const LINE = (name: string, earned: number | null, deducted: number | null, quantity: number | null = null) => ({
  name,
  quantity,
  unitValue: null,
  earned,
  deducted,
});

async function makeUser(name: string): Promise<number> {
  const [row] = await db
    .insert(users)
    .values({ email: `${name.toLowerCase()}@example.com`, name, passwordHash: "x" })
    .returning({ id: users.id });
  return row.id;
}

/** The household sees every payslip; assertions about one person's rows filter by owner. */
async function ownRows(userId: number) {
  return (await listPayslipsForUser(userId)).filter((row) => row.ownerId === userId);
}

function inputFor(periodFrom: string | null, periodTo: string | null, lines = [LINE("Sueldo", 4_500_000, null)]) {
  return normalizePayslipInput({
    employer: "Industrias del Valle S.A.S.",
    periodFrom,
    periodTo,
    totalEarned: lines.reduce((s, l) => s + (l.earned ?? 0), 0),
    totalDeducted: lines.reduce((s, l) => s + (l.deducted ?? 0), 0),
    netPaid: lines.reduce((s, l) => s + (l.earned ?? 0) - (l.deducted ?? 0), 0),
    source: "manual",
    fileName: null,
    lines,
  })!;
}

/** A typed document of one kind (salary by default), one concept line worth `net`. */
function typedInput(periodFrom: string | null, periodTo: string | null, documentType: string, net = 1_800_000) {
  return normalizePayslipInput({
    employer: "Industrias del Valle S.A.S.",
    periodFrom,
    periodTo,
    totalEarned: net,
    totalDeducted: 0,
    netPaid: net,
    documentType,
    payDate: null,
    source: "manual",
    fileName: null,
    lines: [{ name: documentType === "salary" ? "Sueldo" : documentType === "prima" ? "Prima de Servicios" : "Cesantías", quantity: null, unitValue: null, earned: net, deducted: null }],
  })!;
}

describe("savePayslip", () => {
  it("saves a payslip and its lines, and replaces a same-period one only with confirmation", async () => {
    const userId = await makeUser("Ana");
    const first = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    expect(first).toMatchObject({ replaced: false });

    // The same period again: refused, nothing written.
    const again = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31", [LINE("Sueldo", 9_999_999, null)]), { replace: false });
    expect("conflict" in again).toBe(true);
    const rows = await ownRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].netPaid).toBe(4_500_000);

    // Confirmed: replaced with the new figures and lines.
    const replaced = await savePayslip(userId, inputFor("2026-12-01", "2026-12-31", [LINE("Sueldo", 9_999_999, null)]), { replace: true });
    expect(replaced).toMatchObject({ replaced: true });
    const after = await ownRows(userId);
    expect(after).toHaveLength(1);
    expect(after[0].netPaid).toBe(9_999_999);
    expect(after[0].lines).toEqual([LINE("Sueldo", 9_999_999, null)]);
  });

  it("keeps periods apart and periods without one end date apart too", async () => {
    const userId = await makeUser("Bruno");
    await savePayslip(userId, inputFor("2026-01-16", "2027-01-15"), { replace: false });
    await savePayslip(userId, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await savePayslip(userId, inputFor(null, "2026-10-31"), { replace: false });
    const rows = await ownRows(userId);
    expect(rows).toHaveLength(3);
  });

  it("corrects the employer on all of a user's saved payslips at once", async () => {
    const owner = await makeUser("Gabriela");
    const other = await makeUser("Hernan");
    await savePayslip(owner, inputFor("2026-11-01", "2026-11-30"), { replace: false });
    await savePayslip(owner, inputFor("2026-12-01", "2026-12-31"), { replace: false });
    await savePayslip(other, inputFor("2026-12-01", "2026-12-31"), { replace: false });

    expect(await setEmployerForUser(owner, "Empresa Ejemplo S.A.S.")).toBe(2);
    const mine = await ownRows(owner);
    expect(mine.map((r) => r.employer)).toEqual(["Empresa Ejemplo S.A.S.", "Empresa Ejemplo S.A.S."]);
    expect((await ownRows(other)).map((r) => r.employer)).toEqual(["Industrias del Valle S.A.S."]);
    // Clearing the employer works too.
    expect(await setEmployerForUser(owner, "   ")).toBe(2);
    expect((await ownRows(owner)).every((r) => r.employer == null)).toBe(true);
  });

  it("rejects an unusable body", () => {
    expect(normalizePayslipInput({ source: "pdf", lines: [] })).toBe(null);
    expect(normalizePayslipInput({ source: "other", lines: [{ name: "x" }] })).toBe(null);
    expect(normalizePayslipInput({ source: "pdf", lines: [{ name: "" }] })).toBe(null);
    expect(normalizePayslipInput(null)).toBe(null);
    // Identity data is not a field anyone can sneak in: the normaliser keeps only what
    // the schema stores, so an employee ID arriving in the body is simply dropped.
    const kept = normalizePayslipInput({ source: "pdf", lines: [{ name: "Sueldo", employeeId: "1032456789" }] })!;
    expect(kept.lines[0]).not.toHaveProperty("employeeId");
  });
});

describe("household visibility", () => {
  it("shows every member's payslips to the whole household, and only the owner manages them", async () => {
    const owner = await makeUser("Carla");
    const member = await makeUser("David");

    const saved = await savePayslip(owner, inputFor("2026-11-01", "2026-11-30"), { replace: false });
    expect(saved).toMatchObject({ id: expect.anything() });
    const id = "id" in saved ? saved.id : 0;

    // No sharing step: the other member already sees it, with its owner, even with shared = false.
    const memberRow = (await listPayslipsForUser(member)).find((row) => row.id === id);
    expect(memberRow).toMatchObject({ ownerId: owner, mine: false, ownerName: "Carla", shared: false });

    // Only the owner manages it: another member can neither change sharing nor delete it.
    expect(memberRow).toBeDefined();
    expect(await setPayslipShared(member, id, true)).toBe(false);
    expect(await deletePayslip(member, id)).toBe(false);
    expect((await listPayslipsForUser(member)).some((row) => row.id === id)).toBe(true);

    // The owner can still delete it; then nobody sees it.
    expect(await deletePayslip(owner, id)).toBe(true);
    expect((await listPayslipsForUser(member)).some((row) => row.id === id)).toBe(false);
  });

  it("keeps totals per person and adds them only in the explicit Hogar view", async () => {
    const ana = await makeUser("Ana Per");
    const luis = await makeUser("Luis Per");
    await savePayslip(ana, inputFor("2031-11-01", "2031-11-30", [LINE("Sueldo", 4_000_000, null)]), { replace: false });
    await savePayslip(luis, inputFor("2031-11-01", "2031-11-30", [LINE("Sueldo", 2_000_000, null)]), { replace: false });

    const members = [
      { id: ana, name: "Ana Per" },
      { id: luis, name: "Luis Per" },
    ];
    const rows = await listPayslipsForUser(ana);
    const pair = rows.filter((row) => row.ownerId === ana || row.ownerId === luis);

    // Per-person views never mix the two people.
    const anaView = buildPayslipsView(pair.filter((row) => row.ownerId === ana));
    const luisView = buildPayslipsView(pair.filter((row) => row.ownerId === luis));
    expect(anaView.years.find((y) => y.year === "2031")?.net).toBe(4_000_000);
    expect(luisView.years.find((y) => y.year === "2031")?.net).toBe(2_000_000);

    const selection = buildPayslipViewSelection(pair, members, { id: ana, name: "Ana Per" });
    expect(selection.showSelector).toBe(true);
    expect(selection.defaultKey).toBe(String(ana));
    expect(selection.views[String(ana)].years.find((y) => y.year === "2031")?.net).toBe(4_000_000);
    expect(selection.views[String(luis)].years.find((y) => y.year === "2031")?.net).toBe(2_000_000);
    expect(selection.views.household.years.find((y) => y.year === "2031")?.net).toBe(6_000_000);
  });

  it("hides the selector with one member or only one person having payslips", () => {
    const members = [
      { id: 1, name: "Ana" },
      { id: 2, name: "Luis" },
    ];
    const row = (ownerId: number, ownerName: string) => ({
      id: ownerId,
      ownerId,
      mine: ownerId === 1,
      ownerName,
      employer: "Empresa",
      periodFrom: "2031-01-01",
      periodTo: "2031-01-31",
      month: "2031-01",
      totalEarned: 100,
      totalDeducted: 0,
      netPaid: 100,
      documentType: "salary" as const,
      payDate: null,
      incomeTransactionId: null,
      incomeCreated: false,
      source: "manual" as const,
      fileName: null,
      shared: false,
      files: [],
      extraFigures: {},
      lines: [],
    });
    // Two members, only one with payslips: no selector, show that owner's data.
    const one = buildPayslipViewSelection([row(2, "Luis")], members, { id: 1, name: "Ana" });
    expect(one.showSelector).toBe(false);
    expect(one.defaultKey).toBe("2");
    // One member: no selector.
    const single = buildPayslipViewSelection([row(1, "Ana")], [members[0]], { id: 1, name: "Ana" });
    expect(single.showSelector).toBe(false);
    expect(single.defaultKey).toBe("1");
  });
});

describe("buildPayslipsView", () => {
  it("builds the month series with the tracked deductions and the year totals", async () => {
    const userId = await makeUser("Elena");
    const salary = [LINE("Sueldo", 4_500_000, null), LINE("Conectividad", 150_000, null)];
    const deductions = [
      LINE("Aportes Pension Obligatoria", null, 405_000),
      LINE("Aportes Salud Obligatoria", null, 405_000),
      LINE("Retencion en la Fuente", null, 336_000),
      LINE("Otra cosa", null, 10_000),
    ];
    await savePayslip(userId, inputFor("2026-11-01", "2026-11-30", [...salary, ...deductions]), { replace: false });
    await savePayslip(userId, inputFor("2026-12-01", "2026-12-31", [...salary, ...deductions]), { replace: false });
    await savePayslip(userId, inputFor("2025-12-01", "2025-12-31", [LINE("Sueldo", 4_000_000, null)]), { replace: false });

    const rows = await ownRows(userId);
    const view = buildPayslipsView(rows);

    expect(view.series.map((p) => p.month)).toEqual(["2025-12", "2026-11", "2026-12"]);
    const november = view.series.find((p) => p.month === "2026-11")!;
    // Net from the printed figures; only pension, health and withholding are tracked.
    expect(november.net).toBe(4_650_000 - 1_156_000);
    expect(november.pension).toBe(405_000);
    expect(november.health).toBe(405_000);
    expect(november.withholding).toBe(336_000);

    const y2026 = view.years.find((y) => y.year === "2026")!;
    expect(y2026.earned).toBe(9_300_000);
    expect(y2026.deducted).toBe(2_312_000);
    expect(y2026.pension).toBe(810_000);
    expect(y2026.withholding).toBe(672_000);
    expect(view.years.map((y) => y.year)).toEqual(["2026", "2025"]);
  });

  it("shows a net of zero as zero in the series, not as no net", async () => {
    const userId = await makeUser("Cero");
    await savePayslip(userId, inputFor("2026-12-01", "2026-12-31", [LINE("Sueldo", 100, null), LINE("Deducción", null, 100)]), { replace: false });
    const view = buildPayslipsView(await ownRows(userId));
    expect(view.rows[0].netPaid).toBe(0);
    expect(view.series).toHaveLength(1);
    expect(view.series[0].net).toBe(0);
    expect(view.years[0].net).toBe(0);
  });

  it("adds two payslips of the same month (two employers) up", async () => {
    const userId = await makeUser("Fabio");
    await savePayslip(userId, inputFor("2026-09-01", "2026-09-30", [LINE("Sueldo", 2_000_000, null)]), { replace: false });
    await savePayslip(userId, inputFor("2026-09-15", "2026-10-14", [LINE("Jornal", 1_000_000, null)]), { replace: false });
    // September-October is its own month (the period's end month): both stay separate.
    const view = buildPayslipsView(await ownRows(userId));
    expect(view.series.map((p) => p.month)).toEqual(["2026-09", "2026-10"]);
    expect(view.series[0].net).toBe(2_000_000);
    expect(view.series[1].net).toBe(1_000_000);
    expect(view.years[0].earned).toBe(3_000_000);
  });
});

describe("attaching originals", () => {
  it("matches the saved payslip by period and document type, including previous years", async () => {
    const userId = await makeUser("Adjuntos");
    const salary2025 = await savePayslip(userId, typedInput("2025-12-01", "2025-12-31", "salary"), { replace: false });
    const prima2025 = await savePayslip(userId, typedInput("2025-12-01", "2025-12-31", "prima"), { replace: false });
    const rows = await ownRows(userId);
    expect(findAttachablePayslip(rows, { periodFrom: "2025-12-01", periodTo: "2025-12-31" }, "salary")?.id).toBe("id" in salary2025 ? salary2025.id : -1);
    expect(findAttachablePayslip(rows, { periodFrom: "2025-12-01", periodTo: "2025-12-31" }, "prima")?.id).toBe("id" in prima2025 ? prima2025.id : -1);
    expect(findAttachablePayslip(rows, { periodFrom: "2025-12-01", periodTo: "2025-12-31" }, "cesantias")).toBe(null);
    // A row that already has its file is not picked for a second attachment.
    const withFile = rows.map((row) => ({ ...row, files: row.id === (("id" in salary2025) ? salary2025.id : -1) ? [{ id: 1, url: "/x", originalName: "x.pdf", mimeType: "application/pdf", size: 1 }] : row.files }));
    expect(findAttachablePayslip(withFile, { periodFrom: "2025-12-01", periodTo: "2025-12-31" }, "salary")).toBe(null);
  });
});

describe("document types (1.22.0)", () => {
  it("keeps a prima and a cesantías payment of the same period beside the salary", async () => {
    const userId = await makeUser("Tipos");
    const salary = await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "salary"), { replace: false });
    const prima = await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "prima"), { replace: false });
    const cesantias = await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "cesantias"), { replace: false });
    expect(salary).toMatchObject({ replaced: false });
    expect(prima).toMatchObject({ replaced: false });
    expect(cesantias).toMatchObject({ replaced: false });

    // The same period and type again: refused without confirmation, as before.
    const again = await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "prima"), { replace: false });
    expect("conflict" in again).toBe(true);
    // And confirmed, it replaces only its own type.
    const replaced = await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "prima"), { replace: true });
    expect(replaced).toMatchObject({ replaced: true });

    const rows = await ownRows(userId);
    expect(rows.map((row) => row.documentType).sort()).toEqual(["cesantias", "prima", "salary"]);
  });

  it("totals each document type apart in the year", async () => {
    const userId = await makeUser("Totales");
    await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "salary", 3_574_000), { replace: false });
    await savePayslip(userId, typedInput("2026-12-01", "2026-12-31", "prima", 2_250_000), { replace: false });
    await savePayslip(userId, typedInput("2026-11-01", "2026-11-30", "cesantias", 1_750_000), { replace: false });
    await savePayslip(userId, typedInput("2025-12-01", "2025-12-31", "salary", 3_400_000), { replace: false });

    const view = buildPayslipsView(await ownRows(userId));
    const y2026 = view.years.find((y) => y.year === "2026")!;
    expect(y2026.net).toBe(3_574_000 + 2_250_000 + 1_750_000); // hand-computed: all three add up
    expect(y2026.byType.salary).toMatchObject({ net: 3_574_000, count: 1 });
    expect(y2026.byType.prima).toMatchObject({ net: 2_250_000, count: 1 });
    expect(y2026.byType.cesantias).toMatchObject({ net: 1_750_000, count: 1 });
    expect(y2026.byType.cesantias_interest).toMatchObject({ net: 0, count: 0 });
    expect(view.years.find((y) => y.year === "2025")!.byType.salary.net).toBe(3_400_000);
  });
});
