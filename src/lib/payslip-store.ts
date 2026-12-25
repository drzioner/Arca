// Storage and view data for "Mi nómina" (payslips, src/db/schema.ts payslips +
// payslipLines, the /payslips page). Record-keeping only: nothing here writes
// transactions or touches income, budget or reports — the salary's bank deposit is
// already counted there.
//
// Every payslip keeps the user it belongs to (who saved it), and the whole household
// sees every member's payslips and original files. Only the owner manages a payslip:
// editing, deleting and attaching files stay owner-only. Saving a payslip for a period
// the user already has replaces the old one — but only through a save that explicitly
// carries the user's confirmation (replace: true), which the review screen asks for.
// `shared` stays in the schema for existing databases but no longer gates visibility.

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { payslipFiles, payslipLines, payslips, users } from "@/db/schema";
import { classifyConcept, isPayslipDocumentType, type PayslipConceptKind, type PayslipDocumentType, type PayslipExtraFigures } from "@/lib/payslip-parser";
import { payslipExtraFigures } from "@/lib/payslip-parser";
import { payslipFileUrl, removePayslipFiles } from "@/lib/payslip-documents";
import { removePayslipCreatedIncome } from "@/lib/payslip-income";
import { isValidISODate } from "@/lib/date-valid";
export { findAttachablePayslip, type AttachablePayslip } from "@/lib/payslip-attach";

export interface PayslipInputLine {
  name: string;
  quantity: number | null;
  unitValue: number | null;
  earned: number | null;
  deducted: number | null;
}

export interface PayslipInput {
  employer: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  totalEarned: number | null;
  totalDeducted: number | null;
  netPaid: number | null;
  /** Which document of the period this is (salary by default; a prima, cesantías… kept apart). */
  documentType: PayslipDocumentType;
  /** The pay date the income was booked (or linked) on, when asked on save. */
  payDate: string | null;
  source: "pdf" | "manual";
  fileName: string | null;
  lines: PayslipInputLine[];
}

export interface PayslipFileView {
  id: number;
  url: string;
  originalName: string;
  mimeType: string;
  size: number;
}

export interface PayslipRowView {
  id: number;
  /** The household member this payslip belongs to; used to split views per person. */
  ownerId: number;
  /** true = the viewer saved it and controls editing, deleting and files. */
  mine: boolean;
  ownerName: string;
  employer: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  /** The month the period ends in (YYYY-MM), else the start's month; null with no period. */
  month: string | null;
  totalEarned: number | null;
  totalDeducted: number | null;
  netPaid: number | null;
  documentType: PayslipDocumentType;
  payDate: string | null;
  /** The income movement this payslip registered or linked to; incomeCreated says whether it created it. */
  incomeTransactionId: number | null;
  incomeCreated: boolean;
  source: "pdf" | "manual";
  fileName: string | null;
  shared: boolean;
  /** The original PDF (and later attachments): viewable and downloadable from the row. */
  files: PayslipFileView[];
  /** The cesantías/prima/vacation figures the document carries, for the benefit card. */
  extraFigures: PayslipExtraFigures;
  lines: PayslipInputLine[];
}

export type DocumentTypeTotals = Record<PayslipDocumentType, { net: number; earned: number; count: number }>;

export interface YearToDate {
  year: string; // YYYY
  earned: number;
  deducted: number;
  net: number;
  pension: number;
  health: number;
  withholding: number;
  /** Totals per document type: a prima or a cesantías payment never mixes with the salary. */
  byType: DocumentTypeTotals;
}

export interface EvolutionPoint {
  month: string; // YYYY-MM
  net: number | null;
  pension: number | null;
  health: number | null;
  withholding: number | null;
}

export interface PayslipsViewData {
  rows: PayslipRowView[];
  series: EvolutionPoint[];
  years: YearToDate[];
}

// ─── Input normalisation (the save route's only entry point) ────────────────

const MAX_LINES = 80;
const MAX_TEXT = 200;
const MAX_AMOUNT = 1e12;

/** Coerces and caps one saved JSON value; null outside any sane range. */
function numberOrNull(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.abs(value) > MAX_AMOUNT ? null : Math.round(value * 100) / 100;
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_TEXT) : null;
}

function dateOrNull(value: unknown): string | null {
  return typeof value === "string" && isValidISODate(value) ? value : null;
}

/**
 * Normalises a save request body into a PayslipInput. Returns null when the body is
 * unusable: no lines, an unparsable line or a source that is neither pdf nor manual.
 */
export function normalizePayslipInput(body: unknown): PayslipInput | null {
  if (typeof body !== "object" || body == null) return null;
  const b = body as Record<string, unknown>;
  const source = b.source === "manual" ? "manual" : b.source === "pdf" ? "pdf" : null;
  if (!source) return null;

  const rawLines = Array.isArray(b.lines) ? b.lines : [];
  if (rawLines.length === 0 || rawLines.length > MAX_LINES) return null;
  const lines: PayslipInputLine[] = [];
  for (const raw of rawLines) {
    if (typeof raw !== "object" || raw == null) return null;
    const l = raw as Record<string, unknown>;
    const name = textOrNull(l.name);
    if (!name) return null;
    lines.push({
      name,
      quantity: numberOrNull(l.quantity),
      unitValue: numberOrNull(l.unitValue),
      earned: numberOrNull(l.earned),
      deducted: numberOrNull(l.deducted),
    });
  }

  return {
    employer: textOrNull(b.employer),
    periodFrom: dateOrNull(b.periodFrom),
    periodTo: dateOrNull(b.periodTo),
    totalEarned: numberOrNull(b.totalEarned),
    totalDeducted: numberOrNull(b.totalDeducted),
    netPaid: numberOrNull(b.netPaid),
    documentType: isPayslipDocumentType(b.documentType) ? b.documentType : "salary",
    payDate: dateOrNull(b.payDate),
    source,
    fileName: textOrNull(b.fileName),
    lines,
  };
}

// ─── Save ────────────────────────────────────────────────────────────────────

export type SaveResult = { id: number; replaced: boolean } | { conflict: { id: number; netPaid: number | null } };

function isUniqueConstraintError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY" || code === "SQLITE_CONSTRAINT") return true;
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

/** The user's own payslip for exactly this period and document type, if one is already saved. */
export async function findSamePeriod(userId: number, periodFrom: string | null, periodTo: string | null, documentType: PayslipDocumentType = "salary"): Promise<{ id: number; netPaid: number | null } | null> {
  const rows = await db
    .select({ id: payslips.id, netPaid: payslips.netPaid })
    .from(payslips)
    // `IS` so a manual payslip without one of the dates still matches its own NULL.
    .where(and(
      eq(payslips.userId, userId),
      eq(payslips.documentType, documentType),
      sql`${payslips.periodFrom} IS ${periodFrom} AND ${payslips.periodTo} IS ${periodTo}`,
    ))
    .limit(1);
  const row = rows[0];
  return row ? { id: row.id, netPaid: row.netPaid } : null;
}

/**
 * Saves a payslip for the user. With `id` it replaces that row (edit); otherwise a
 * same-period, same-type row is replaced only when `replace` carries the user's
 * confirmation — without it a conflict is returned instead of writing anything. A
 * different document type of the same period (a prima beside the salary) is its own
 * record and never conflicts.
 */
export async function savePayslip(userId: number, input: PayslipInput, opts: { replace: boolean; id?: number }): Promise<SaveResult> {
  if (opts.id != null) {
    const owned = await db.select({ id: payslips.id }).from(payslips).where(and(eq(payslips.id, opts.id), eq(payslips.userId, userId))).limit(1);
    if (owned.length === 0) return { conflict: { id: opts.id, netPaid: null } };
    try {
      const id = await writePayslip(userId, input, owned[0].id);
      return { id, replaced: true };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const conflict = await findSamePeriod(userId, input.periodFrom, input.periodTo, input.documentType);
        if (conflict && conflict.id !== opts.id) return { conflict };
      }
      throw error;
    }
  }

  const existing = await findSamePeriod(userId, input.periodFrom, input.periodTo, input.documentType);
  if (existing && !opts.replace) return { conflict: existing };
  try {
    const id = await writePayslip(userId, input, existing?.id);
    return { id, replaced: existing != null };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      // Another request inserted the same period/type between the check and the write.
      const conflict = await findSamePeriod(userId, input.periodFrom, input.periodTo, input.documentType);
      if (conflict) {
        if (opts.replace) {
          const id = await writePayslip(userId, input, conflict.id);
          return { id, replaced: true };
        }
        return { conflict };
      }
    }
    throw error;
  }
}

async function writePayslip(userId: number, input: PayslipInput, id: number | undefined): Promise<number> {
  const values = {
    userId,
    employer: input.employer,
    periodFrom: input.periodFrom,
    periodTo: input.periodTo,
    totalEarned: input.totalEarned,
    totalDeducted: input.totalDeducted,
    netPaid: input.netPaid,
    documentType: input.documentType,
    payDate: input.payDate,
    source: input.source,
    fileName: input.fileName,
    updatedAt: new Date().toISOString().slice(0, 19).replace("T", " "),
  };

  return db.transaction((tx) => {
    let payslipId = id;
    if (payslipId != null) {
      tx.update(payslips).set(values).where(eq(payslips.id, payslipId)).run();
      tx.delete(payslipLines).where(eq(payslipLines.payslipId, payslipId)).run();
    } else {
      payslipId = Number(tx.insert(payslips).values(values).run().lastInsertRowid);
    }
    tx.insert(payslipLines).values(
      input.lines.map((line, position) => ({ payslipId: payslipId!, position, name: line.name, quantity: line.quantity, unitValue: line.unitValue, earned: line.earned, deducted: line.deducted })),
    ).run();
    return payslipId;
  });
}

// ─── Sharing and deletion (owner only) ──────────────────────────────────────

/** Kept for the existing API and column; the UI no longer offers a share toggle. */
export async function setPayslipShared(userId: number, id: number, shared: boolean): Promise<boolean> {
  const result = await db.update(payslips).set({ shared, updatedAt: new Date().toISOString().slice(0, 19).replace("T", " ") }).where(and(eq(payslips.id, id), eq(payslips.userId, userId))).run();
  return result.changes > 0;
}

/**
 * Corrects the employer on every payslip this user owns (e.g. rows saved before the
 * parser stopped reading the employee's name as the employer). Returns rows changed.
 */
export async function setEmployerForUser(userId: number, employer: string | null): Promise<number> {
  const result = await db
    .update(payslips)
    .set({ employer: textOrNull(employer), updatedAt: new Date().toISOString().slice(0, 19).replace("T", " ") })
    .where(eq(payslips.userId, userId))
    .run();
  return result.changes;
}

export async function deletePayslip(userId: number, id: number, opts: { removeTransaction?: boolean } = {}): Promise<boolean> {
  const owned = await db.select({ id: payslips.id }).from(payslips).where(and(eq(payslips.id, id), eq(payslips.userId, userId))).limit(1);
  if (owned.length === 0) return false;
  // The movement the payslip CREATED goes with it when the owner asks (the confirm
  // dialog asks); one it only linked is the owner's own record and never moves.
  if (opts.removeTransaction === true) await removePayslipCreatedIncome(id);
  await removePayslipFiles(id);
  const result = await db.delete(payslips).where(and(eq(payslips.id, id), eq(payslips.userId, userId))).run();
  return result.changes > 0;
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** Every payslip of the household; `mine` marks the ones the viewer owns. */
export async function listPayslipsForUser(userId: number): Promise<PayslipRowView[]> {
  const rows = await db
    .select({
      id: payslips.id,
      userId: payslips.userId,
      ownerName: users.name,
      employer: payslips.employer,
      periodFrom: payslips.periodFrom,
      periodTo: payslips.periodTo,
      totalEarned: payslips.totalEarned,
      totalDeducted: payslips.totalDeducted,
      netPaid: payslips.netPaid,
      documentType: payslips.documentType,
      payDate: payslips.payDate,
      incomeTransactionId: payslips.incomeTransactionId,
      incomeCreated: payslips.incomeCreated,
      source: payslips.source,
      fileName: payslips.fileName,
      shared: payslips.shared,
    })
    .from(payslips)
    .innerJoin(users, eq(users.id, payslips.userId))
    .orderBy(asc(payslips.id));

  const ids = rows.map((r) => r.id);
  const lines = ids.length > 0
    ? await db.select().from(payslipLines).where(inArray(payslipLines.payslipId, ids)).orderBy(asc(payslipLines.payslipId), asc(payslipLines.position))
    : [];
  const files = ids.length > 0
    ? await db
        .select({ id: payslipFiles.id, payslipId: payslipFiles.payslipId, originalName: payslipFiles.originalName, mimeType: payslipFiles.mimeType, size: payslipFiles.size })
        .from(payslipFiles)
        .where(inArray(payslipFiles.payslipId, ids))
        .orderBy(asc(payslipFiles.id))
    : [];

  return rows
    .map((row) => {
      const rowLines = lines
        .filter((l) => l.payslipId === row.id)
        .map((l) => ({ name: l.name, quantity: l.quantity, unitValue: l.unitValue, earned: l.earned, deducted: l.deducted }));
      return {
        id: row.id,
        ownerId: row.userId,
        mine: row.userId === userId,
        ownerName: row.ownerName,
        employer: row.employer,
        periodFrom: row.periodFrom,
        periodTo: row.periodTo,
        month: row.periodTo?.slice(0, 7) ?? row.periodFrom?.slice(0, 7) ?? null,
        totalEarned: row.totalEarned,
        totalDeducted: row.totalDeducted,
        netPaid: row.netPaid,
        documentType: isPayslipDocumentType(row.documentType) ? row.documentType : "salary",
        payDate: row.payDate,
        incomeTransactionId: row.incomeTransactionId,
        incomeCreated: row.incomeCreated,
        source: row.source === "manual" ? ("manual" as const) : ("pdf" as const),
        fileName: row.fileName,
        shared: row.shared,
        files: files
          .filter((f) => f.payslipId === row.id)
          .map((f) => ({ id: f.id, url: payslipFileUrl(f.id), originalName: f.originalName, mimeType: f.mimeType, size: f.size })),
        extraFigures: payslipExtraFigures(rowLines),
        lines: rowLines,
      };
    })
    .sort(byPeriod);
}

/** Newest period first; a payslip without a period sorts last. */
function byPeriod(a: PayslipRowView, b: PayslipRowView): number {
  const key = (r: PayslipRowView) => r.periodTo ?? r.periodFrom ?? "";
  return key(b).localeCompare(key(a));
}

// ─── The page's view data (pure, unit-tested) ───────────────────────────────

/**
 * The evolution series and the year-to-date totals, month by month: net paid and the
 * three tracked deductions (pension, health, withholding) that the income tax return
 * asks about, plus the totals per document type (a prima or a cesantías payment never
 * mixes with the salary's figures). Two payslips for one month (two employers) add up.
 */
export function buildPayslipsView(rows: PayslipRowView[]): PayslipsViewData {
  const byMonth = new Map<string, { net: number; hasNet: boolean; pension: number; health: number; withholding: number }>();
  const byYear = new Map<string, YearToDate>();

  const emptyYear = (): YearToDate => ({
    year: "",
    earned: 0,
    deducted: 0,
    net: 0,
    pension: 0,
    health: 0,
    withholding: 0,
    byType: {
      salary: { net: 0, earned: 0, count: 0 },
      prima: { net: 0, earned: 0, count: 0 },
      vacations: { net: 0, earned: 0, count: 0 },
      cesantias: { net: 0, earned: 0, count: 0 },
      cesantias_interest: { net: 0, earned: 0, count: 0 },
      other: { net: 0, earned: 0, count: 0 },
    },
  });

  for (const row of rows) {
    const month = row.month;
    const year = (row.periodTo ?? row.periodFrom)?.slice(0, 4) ?? null;
    const net = row.netPaid ?? (row.totalEarned != null && row.totalDeducted != null ? roundToCents(row.totalEarned - row.totalDeducted) : null);

    if (month != null) {
      const point = byMonth.get(month) ?? { net: 0, hasNet: false, pension: 0, health: 0, withholding: 0 };
      if (net != null) {
        point.net = roundToCents(point.net + net);
        point.hasNet = true;
      }
      for (const line of row.lines) {
        const kind = classifyConcept(line.name);
        if (kind === "pension") point.pension = roundToCents(point.pension + (line.deducted ?? 0));
        if (kind === "health") point.health = roundToCents(point.health + (line.deducted ?? 0));
        if (kind === "withholding") point.withholding = roundToCents(point.withholding + (line.deducted ?? 0));
      }
      byMonth.set(month, point);
    }

    if (year != null) {
      const totals = byYear.get(year) ?? emptyYear();
      totals.year = year;
      totals.earned = roundToCents(totals.earned + (row.totalEarned ?? sumLines(row.lines, "earned")));
      totals.deducted = roundToCents(totals.deducted + (row.totalDeducted ?? sumLines(row.lines, "deducted")));
      if (net != null) totals.net = roundToCents(totals.net + net);
      for (const line of row.lines) {
        const kind = classifyConcept(line.name);
        if (kind === "pension") totals.pension = roundToCents(totals.pension + (line.deducted ?? 0));
        if (kind === "health") totals.health = roundToCents(totals.health + (line.deducted ?? 0));
        if (kind === "withholding") totals.withholding = roundToCents(totals.withholding + (line.deducted ?? 0));
      }
      const byType = totals.byType[row.documentType];
      byType.count += 1;
      byType.earned = roundToCents(byType.earned + (row.totalEarned ?? sumLines(row.lines, "earned")));
      if (net != null) byType.net = roundToCents(byType.net + net);
      byYear.set(year, totals);
    }
  }

  const series: EvolutionPoint[] = [...byMonth.entries()]
    .map(([month, { hasNet, ...point }]) => ({ month, ...point, net: hasNet ? point.net : null }))
    .sort((a, b) => a.month.localeCompare(b.month));

  const years: YearToDate[] = [...byYear.entries()]
    .map(([, totals]) => totals)
    .sort((a, b) => b.year.localeCompare(a.year));

  return { rows, series, years };
}

/**
 * The payslips of one year (the period's end year, else the start's): what the main
 * view shows — previous years are browsed in the history view. A payslip without a
 * period belongs to no year and stays out of both.
 */
export function rowsForYear(rows: PayslipRowView[], year: string): PayslipRowView[] {
  return rows.filter((row) => ((row.periodTo ?? row.periodFrom)?.slice(0, 4) ?? null) === year);
}

// ─── Per-person pages (household view vs one member) ────────────────────────

export interface PayslipPerson {
  id: number;
  name: string;
}

/** The household members who can carry payslips (finished onboarding), by name. */
export async function listPayslipPeople(): Promise<PayslipPerson[]> {
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(eq(users.onboardingComplete, true))
    .orderBy(asc(users.name), asc(users.id));
}

export interface PayslipViewSelection {
  /** View data per selector key: a member id as text, or `household` for the sum. */
  views: Record<string, PayslipsViewData>;
  /** The selector starts on the signed-in user, or on the only owner when nobody else has payslips. */
  defaultKey: string;
  showSelector: boolean;
  members: PayslipPerson[];
}

/**
 * Builds the view data the two payslip pages switch between: one per member plus
 * `household`, which is explicitly the sum of everyone. The selector only appears when
 * more than one member exists and more than one of them has payslips; with one member
 * or one owner there is nothing to choose and the page shows that person's data.
 * Totals are never silently summed across people: each key only sees its own rows.
 */
export function buildPayslipViewSelection(
  rows: PayslipRowView[],
  membersIn: PayslipPerson[],
  viewer: PayslipPerson,
  year?: string,
): PayslipViewSelection {
  const members = membersIn.some((m) => m.id === viewer.id) ? membersIn : [...membersIn, viewer];
  const ownerIds = new Set(rows.map((row) => row.ownerId));
  const showSelector = members.length > 1 && ownerIds.size > 1;
  const soleOwner = ownerIds.size === 1 ? String([...ownerIds][0]) : null;
  const defaultKey = showSelector ? String(viewer.id) : soleOwner ?? String(viewer.id);
  const keys = showSelector ? [...members.map((m) => String(m.id)), "household"] : [defaultKey];
  const views: Record<string, PayslipsViewData> = {};
  for (const key of keys) {
    const filtered = key === "household" ? rows : rows.filter((row) => row.ownerId === Number(key));
    views[key] = buildPayslipsView(year ? rowsForYear(filtered, year) : filtered);
  }
  return { views, defaultKey, showSelector, members };
}

function sumLines(lines: PayslipInputLine[], field: "earned" | "deducted"): number {
  return roundToCents(lines.reduce((sum, line) => sum + (line[field] ?? 0), 0));
}

function roundToCents(value: number): number {
  return Math.round(value * 100) / 100;
}

export type { PayslipConceptKind, PayslipDocumentType };
