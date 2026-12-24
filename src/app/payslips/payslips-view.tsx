"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  IconBuilding,
  IconChevronDown,
  IconFileText,
  IconFileUpload,
  IconHistory,
  IconLoader2,
  IconPaperclip,
  IconPencil,
  IconPlus,
  IconTrash,
  IconUsersGroup,
} from "@tabler/icons-react";
import { Amount } from "@/components/clear/amount";
import { ClearChip } from "@/components/clear/chip";
import { ClearSwitch } from "@/components/clear/switch";
import { ClearCard, ClearCardHeader } from "@/components/clear/card";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, CLEAR_INPUT_CLASS } from "@/components/clear/field";
import { MoneyClearInput } from "@/components/clear/money-input";
import { ListRow } from "@/components/clear/list-row";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { PdfPasswordForm } from "@/components/pdf-password-form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { formatEur } from "@/lib/format";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import type { PayslipIncomeMatch, SalaryIncomeContext } from "@/lib/payslip-income";
import { canRegisterPayslipIncome, lastBusinessDayOfPeriod, incomeRegistrationDisabledBefore } from "@/lib/payslip-dates";
import { PAYSLIP_DOCUMENT_TYPES, payslipExtraFigures } from "@/lib/payslip-parser";
import type { EvolutionPoint, PayslipInputLine, PayslipRowView, PayslipsViewData } from "@/lib/payslip-store";
import type { PayslipDocumentType, PayslipExtraFigures, PayslipWarning, ParsedPayslip } from "@/lib/payslip-parser";
import { AttachFilesDialog, FileChip } from "./payslip-file-ui";

interface Props {
  /** Only the current year: previous years are browsed in the history view. */
  data: PayslipsViewData;
  /** Every year's rows: attach-originals matches periods outside the current view. */
  allRows: PayslipRowView[];
  year: string;
  totalCount: number;
  hasOlderYears: boolean;
  /** The funds-month setting's start: a pay date before it registers no movement unless the user asks. */
  incomeFundingSince: string | null;
  accounts: { accountNumber: string; displayName: string | null }[];
  salary: SalaryIncomeContext;
}

interface Review {
  payslip: ParsedPayslip;
  fileName: string;
  /** The picked File is kept so the original is stored after the payslip row is saved. */
  file: File;
  documentType: PayslipDocumentType;
  payDate: string;
  registerIncome: boolean;
  account: string | null;
  incomeMatches: PayslipIncomeMatch[];
  linkChoice: number | "new" | null;
}

interface IncomePrompt {
  payslipId: number;
  basePayload: Record<string, unknown>;
  candidates: PayslipIncomeMatch[];
  busy: boolean;
}

/** A concept row being typed by hand; every money cell is text until it is read back. */
interface DraftLine {
  name: string;
  quantity: string;
  unitValue: string;
  earned: string;
  deducted: string;
}

const emptyDraftLine = (): DraftLine => ({ name: "", quantity: "", unitValue: "", earned: "", deducted: "" });

// ─── The bulk review (several files at once) ────────────────────────────────

type BulkStatus =
  | "reading"
  | "ok"
  | "needsPassword"
  | "wrongPassword"
  | "notRecognised"
  | "tooLarge"
  | "pdfUnreadable"
  | "notPdf"
  | "duplicate"
  | "saving"
  | "saved"
  | "error";

interface BulkItem {
  key: string;
  file: File;
  status: BulkStatus;
  payslip?: ParsedPayslip;
  documentType: PayslipDocumentType;
  payDate: string;
  registerIncome: boolean;
  account: string | null;
  income?: { linked: boolean; transactionId: number } | null;
  incomeMatches: PayslipIncomeMatch[];
  linkChoice: number | "new" | null;
  savedId?: number;
  fileError?: boolean;
  incomeError?: string;
}

/** Only one automatic link choice: a single exact match; near or several ask the owner. */
function defaultLinkChoice(matches: PayslipIncomeMatch[]): number | "new" | null {
  return matches.length === 1 && matches[0].strength === "exact" ? matches[0].id : null;
}

/** Uploads the kept original; retries once and reports failure so the UI warns. */
async function uploadPayslipFile(payslipId: number, file: File): Promise<boolean> {
  const send = async () => {
    const body = new FormData();
    body.append("payslipId", String(payslipId));
    body.append("file", file);
    const res = await fetch("/api/payslips/files", { method: "POST", body });
    return res.ok;
  };
  try {
    if (await send()) return true;
  } catch {
    // Retry once below.
  }
  try {
    return await send();
  } catch {
    return false;
  }
}

function incomeErrorKey(code: string): string {
  switch (code) {
    case "unknownAccount": return "incomeUnknownAccount";
    case "invalidNet": return "incomeInvalidNet";
    case "ambiguous": return "incomeAmbiguous";
    case "month_closed": return "monthClosed";
    default: return "unknown";
  }
}

export function PayslipsView({ data, allRows, year, totalCount, hasOlderYears, incomeFundingSince, accounts, salary }: Props) {
  const t = useTranslations("payroll");
  const tWarn = useTranslations("payroll.warnings");
  const tPassword = useTranslations("pdfPassword");
  const locale = useLocale();
  const router = useRouter();
  const confirm = useConfirm();

  const fileRef = useRef<HTMLInputElement>(null);
  const attachRef = useRef<HTMLInputElement>(null);
  const pendingPdf = useRef<File | null>(null);
  const pendingAttachRow = useRef<number | null>(null);
  const passwordBusy = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<{ fileName: string; wrong: boolean; busy: boolean } | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [saving, setSaving] = useState(false);
  // The manual form: null = closed; `edit` null = a fresh entry, else editing that row.
  const [form, setForm] = useState<{ edit: PayslipRowView | null; preset?: PayslipInputLine[]; presetEmployer?: string | null; presetPeriod?: [string | null, string | null] } | null>(null);

  const [expanded, setExpanded] = useState<number | null>(null);
  const [bulkEmployerOpen, setBulkEmployerOpen] = useState(false);
  const [bulk, setBulk] = useState<BulkItem[] | null>(null);
  // The one password prompt of a bulk upload: asked once, applied to every protected
  // file of the batch. The password lives only in the form while it is open.
  const [bulkPassword, setBulkPassword] = useState<{ wrong: boolean; busy: boolean; fileName: string | null } | null>(null);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [pendingAttach, setPendingAttach] = useState<{ payslipId: number; file: File } | null>(null);
  const [incomePrompt, setIncomePrompt] = useState<IncomePrompt | null>(null);

  const monthFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const dayFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const asDate = (iso: string) => new Date(`${iso}T12:00:00`);
  const monthLabel = (month: string) => {
    const d = new Date(`${month}-15T12:00:00`);
    return Number.isNaN(d.getTime()) ? month : new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(d);
  };
  const periodLabel = (row: { periodFrom: string | null; periodTo: string | null }) => {
    if (row.periodFrom && row.periodTo) {
      return row.periodFrom.slice(0, 4) === row.periodTo.slice(0, 4)
        ? `${dayFmt.format(asDate(row.periodFrom))} – ${monthFmt.format(asDate(row.periodTo))}`
        : `${monthFmt.format(asDate(row.periodFrom))} – ${monthFmt.format(asDate(row.periodTo))}`;
    }
    return (row.periodFrom ?? row.periodTo) ? monthFmt.format(asDate((row.periodFrom ?? row.periodTo)!)) : t("noPeriod");
  };

  /** Whether one of MY payslips already covers this period and document type. */
  const findDuplicate = (payslip: ParsedPayslip, documentType: PayslipDocumentType): PayslipRowView | undefined =>
    data.rows.find(
      (row) =>
        row.mine &&
        row.documentType === documentType &&
        (row.periodTo ?? null) === (payslip.periodTo ?? null) &&
        (row.periodFrom ?? null) === (payslip.periodFrom ?? null),
    );

  // ── Single-file flow (the original review dialog) ──

  async function sendPdf(file: File, password?: string) {
    setUploading(true);
    setError(null);
    const body = new FormData();
    body.append("file", file);
    if (password !== undefined) body.append("password", password);
    try {
      const res = await fetch("/api/payslips/preview", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as {
        payslip?: ParsedPayslip;
        type?: PayslipDocumentType;
        salaryAccount?: string | null;
        incomeMatches?: PayslipIncomeMatch[];
        error?: string;
      };
      if (!res.ok) {
        if (json.error === "pdfPassword" || json.error === "pdfWrongPassword") {
          pendingPdf.current = file;
          setPasswordPrompt({ fileName: file.name, wrong: json.error === "pdfWrongPassword", busy: false });
          setUploading(false);
          return;
        }
        pendingPdf.current = null;
        setPasswordPrompt(null);
        setUploading(false);
        setError(json.error ?? "unknown");
        return;
      }
      pendingPdf.current = null;
      setPasswordPrompt(null);
      setUploading(false);
      if (!json.payslip) {
        setError("unknown");
        return;
      }
      const documentType = json.type ?? "other";
      const payDate = lastBusinessDayOfPeriod(json.payslip.periodTo) ?? "";
      const incomeMatches = Array.isArray(json.incomeMatches) ? json.incomeMatches : [];
      setReview({
        payslip: json.payslip,
        fileName: file.name,
        file,
        documentType,
        payDate,
        registerIncome:
          canRegisterPayslipIncome({ documentType, netPaid: json.payslip.netPaid, payDate }) &&
          !incomeRegistrationDisabledBefore(incomeFundingSince, payDate),
        account: json.salaryAccount !== undefined ? json.salaryAccount : salary.salaryAccount,
        incomeMatches,
        linkChoice: defaultLinkChoice(incomeMatches),
      });
    } catch {
      pendingPdf.current = null;
      setPasswordPrompt(null);
      setUploading(false);
      setError("unknown");
    }
  }

  function upload(file: File) {
    pendingPdf.current = null;
    setPasswordPrompt(null);
    void sendPdf(file);
  }

  async function submitPassword(password: string) {
    const file = pendingPdf.current;
    if (!file || passwordBusy.current) return;
    passwordBusy.current = true;
    setPasswordPrompt((p) => (p ? { ...p, busy: true } : p));
    try {
      await sendPdf(file, password);
    } finally {
      passwordBusy.current = false;
    }
  }

  function cancelPassword() {
    if (passwordBusy.current) return;
    pendingPdf.current = null;
    setPasswordPrompt(null);
  }

  // ── The files: attach, view, download, delete ──

  async function attachFile(rowId: number, file: File) {
    const body = new FormData();
    body.append("payslipId", String(rowId));
    body.append("file", file);
    const res = await fetch("/api/payslips/files", { method: "POST", body });
    if (res.ok) {
      router.refresh();
    } else {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setError(
        json.error === "File is too large (max 10 MB)"
          ? "tooLarge"
          : json.error === "Only PDF, PNG, JPG and WEBP are allowed" || json.error === "File contents do not match its type"
            ? "notPdf"
            : "unknown",
      );
    }
  }

  async function removeFile(fileId: number) {
    const res = await fetch(`/api/payslips/files/${fileId}`, { method: "DELETE" });
    if (res.ok) router.refresh();
  }

  // ── Saving ──

  /** POSTs a payslip; on a same-period, same-type conflict asks, then repeats with replace. */
  async function persist(payload: Record<string, unknown>, opts: { file?: File | null } = {}): Promise<boolean> {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/payslips/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        id?: number;
        conflict?: { id: number; netPaid: number | null };
        income?: { linked?: boolean; transactionId?: number; error?: string; candidates?: PayslipIncomeMatch[] } | null;
        error?: string;
      };
      setSaving(false);
      if (json.conflict) {
        const ok = await confirm({
          title: t("replaceTitle"),
          body: t("replaceBody", { net: formatEur(json.conflict.netPaid ?? 0) }),
          confirmLabel: t("replaceConfirm"),
        });
        if (!ok) return false;
        return persist({ ...payload, replace: true }, opts);
      }
      if (!res.ok) {
        setError(json.error === "month_closed" ? "monthClosed" : json.error ?? "unknown");
        return false;
      }

      const savedId = typeof json.id === "number" ? json.id : null;
      let problem: string | null = null;
      // The kept File is stored only now that the payslip row has an id. Retry inside
      // uploadPayslipFile; a failure keeps the File and warns with a retry action.
      if (opts.file && savedId != null) {
        const attached = await uploadPayslipFile(savedId, opts.file);
        if (!attached) {
          setPendingAttach({ payslipId: savedId, file: opts.file });
          problem = "fileAttachFailed";
        } else {
          setPendingAttach(null);
        }
      }

      const incomeIssue = json.income && typeof json.income.error === "string" ? json.income : null;
      if (incomeIssue?.error === "ambiguous" && Array.isArray(incomeIssue.candidates) && incomeIssue.candidates.length > 0 && savedId != null) {
        setIncomePrompt({ payslipId: savedId, basePayload: payload, candidates: incomeIssue.candidates, busy: false });
        setReview(null);
        setForm(null);
        router.refresh();
        if (problem) setError(problem);
        return true;
      }
      if (incomeIssue?.error) problem = incomeErrorKey(incomeIssue.error);
      if (problem) setError(problem);
      setReview(null);
      setForm(null);
      router.refresh();
      return true;
    } catch {
      setSaving(false);
      setError("unknown");
      return false;
    }
  }

  async function retryPendingAttach() {
    if (!pendingAttach) return;
    const ok = await uploadPayslipFile(pendingAttach.payslipId, pendingAttach.file);
    if (ok) {
      setPendingAttach(null);
      setError(null);
      router.refresh();
    } else {
      setError("fileAttachFailed");
    }
  }

  /** Answers the server's question when near or multiple income matches need a choice. */
  async function resolveIncomePrompt(choice: number | "new") {
    if (!incomePrompt || incomePrompt.busy) return;
    setIncomePrompt({ ...incomePrompt, busy: true });
    const base = { ...incomePrompt.basePayload };
    delete base.linkTransactionId;
    delete base.createNewIncome;
    delete base.replace;
    const payload = {
      ...base,
      id: incomePrompt.payslipId,
      registerIncome: true,
      ...(choice === "new" ? { createNewIncome: true } : { linkTransactionId: choice }),
    };
    try {
      const res = await fetch("/api/payslips/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        income?: { error?: string; candidates?: PayslipIncomeMatch[] } | null;
        error?: string;
      };
      if (res.ok && json.income && json.income.error === "ambiguous") {
        setIncomePrompt({ ...incomePrompt, candidates: json.income.candidates ?? incomePrompt.candidates, busy: false });
        return;
      }
      setIncomePrompt(null);
      if (res.ok && json.income?.error) setError(incomeErrorKey(json.income.error));
      else if (!res.ok) setError(json.error === "month_closed" ? "monthClosed" : json.error ?? "unknown");
      else setError(null);
      router.refresh();
    } catch {
      setIncomePrompt({ ...incomePrompt, busy: false });
      setError("unknown");
    }
  }

  function saveExtras(
    documentType: PayslipDocumentType,
    netPaid: number | null,
    payDate: string,
    registerIncome: boolean,
    account: string | null,
    linkChoice: number | "new" | null = null,
  ): Record<string, unknown> {
    const canRegister = registerIncome && canRegisterPayslipIncome({ documentType, netPaid, payDate });
    return {
      documentType,
      payDate: payDate || null,
      registerIncome: canRegister,
      account: canRegister ? account : undefined,
      ...(canRegister && typeof linkChoice === "number" ? { linkTransactionId: linkChoice } : {}),
      ...(canRegister && linkChoice === "new" ? { createNewIncome: true } : {}),
    };
  }

  function reviewPayload(review: Review, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      employer: review.payslip.employer,
      periodFrom: review.payslip.periodFrom,
      periodTo: review.payslip.periodTo,
      totalEarned: review.payslip.totalEarned,
      totalDeducted: review.payslip.totalDeducted,
      netPaid: review.payslip.netPaid,
      source: "pdf",
      fileName: review.fileName,
      lines: review.payslip.concepts.map((c) => ({ name: c.name, quantity: c.quantity, unitValue: c.unitValue, earned: c.earned, deducted: c.deducted })),
      ...saveExtras(review.documentType, review.payslip.netPaid, review.payDate, review.registerIncome, review.account, review.linkChoice),
      ...extra,
    };
  }

  async function toggleShare(row: PayslipRowView, shared: boolean) {
    const res = await fetch("/api/payslips", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: row.id, shared }),
    });
    if (res.ok) router.refresh();
  }

  async function remove(row: PayslipRowView, removeTransaction: boolean) {
    setError(null);
    const res = await fetch("/api/payslips", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: row.id, removeTransaction }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setError(json.error === "month_closed" ? "monthClosed" : "unknown");
      return;
    }
    router.refresh();
  }

  async function setEmployerEverywhere(employer: string): Promise<boolean> {
    setError(null);
    const res = await fetch("/api/payslips", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employer }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      setError(json.error ?? "unknown");
      return false;
    }
    setBulkEmployerOpen(false);
    router.refresh();
    return true;
  }

  function editManually(row: PayslipRowView) {
    setForm({ edit: row });
  }

  // ── The bulk upload flow ──

  function onFilesPicked(files: File[]) {
    const picked = files.filter((f) => f.size > 0);
    // Never silent: an empty selection says so.
    if (picked.length === 0) {
      setError("emptyFiles");
      return;
    }
    if (picked.length === 1) {
      void upload(picked[0]);
      return;
    }
    setError(null);
    const items: BulkItem[] = picked.map((file, i) => ({
      key: `${Date.now()}-${i}`,
      file,
      status: "reading",
      documentType: "salary",
      payDate: "",
      registerIncome: false,
      account: salary.salaryAccount,
      incomeMatches: [],
      linkChoice: null,
    }));
    setBulk(items);
    void runBulkQueue(items);
  }

  /** Reads every file through the preview endpoint; a password is asked once for the batch. */
  async function runBulkQueue(items: BulkItem[], password?: string) {
    const updated = [...items];
    let needsPasswordFile: string | null = null;
    for (let i = 0; i < updated.length; i++) {
      const item = updated[i];
      if (!["reading", "needsPassword", "wrongPassword"].includes(item.status)) continue;
      const result = await previewBulkFile(item, password);
      updated[i] = result.item;
      if (result.needsPassword) needsPasswordFile = item.file.name;
      setBulk((cur) => (cur ? [...cur] : null));
      if (result.item.status === "ok") {
        // Two files of the same period and type in one batch: the later one is a duplicate.
        const twin = updated.find(
          (other, j) =>
            j < i &&
            other.status === "ok" &&
            other.documentType === result.item.documentType &&
            (other.payslip?.periodTo ?? null) === (result.item.payslip?.periodTo ?? null) &&
            (other.payslip?.periodFrom ?? null) === (result.item.payslip?.periodFrom ?? null),
        );
        if (twin) {
          updated[i].status = "duplicate";
          setBulk((cur) => (cur ? [...cur] : null));
        }
      }
    }
    setBulk((cur) => (cur ? updated : null));
    if (needsPasswordFile != null) {
      setBulkPassword({ wrong: password != null, busy: false, fileName: needsPasswordFile });
    } else if (password != null) {
      setBulkPassword(null);
    }
  }

  async function previewBulkFile(item: BulkItem, password?: string): Promise<{ item: BulkItem; needsPassword: boolean }> {
    const body = new FormData();
    body.append("file", item.file);
    if (password !== undefined) body.append("password", password);
    try {
      const res = await fetch("/api/payslips/preview", { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as {
        payslip?: ParsedPayslip;
        type?: PayslipDocumentType;
        salaryAccount?: string | null;
        incomeMatches?: PayslipIncomeMatch[];
        error?: string;
      };
      if (json.error === "pdfPassword") return { item: { ...item, status: "needsPassword" }, needsPassword: true };
      if (json.error === "pdfWrongPassword") return { item: { ...item, status: "wrongPassword" }, needsPassword: true };
      if (json.error != null || !json.payslip) {
        return { item: { ...item, status: json.error === "tooLarge" ? "tooLarge" : json.error === "notPdf" ? "notPdf" : json.error === "pdfUnreadable" ? "pdfUnreadable" : "notRecognised" }, needsPassword: false };
      }
      const documentType = json.type ?? "other";
      const payDate = lastBusinessDayOfPeriod(json.payslip.periodTo) ?? "";
      const incomeMatches = Array.isArray(json.incomeMatches) ? json.incomeMatches : [];
      const known = findDuplicate(json.payslip, documentType);
      if (known) return { item: { ...item, status: "duplicate", payslip: json.payslip, documentType, payDate }, needsPassword: false };
      return {
        item: {
          ...item,
          status: "ok",
          payslip: json.payslip,
          documentType,
          payDate,
          registerIncome:
            canRegisterPayslipIncome({ documentType, netPaid: json.payslip.netPaid, payDate }) &&
            !incomeRegistrationDisabledBefore(incomeFundingSince, payDate),
          account: json.salaryAccount !== undefined ? json.salaryAccount : item.account,
          incomeMatches,
          linkChoice: defaultLinkChoice(incomeMatches),
        },
        needsPassword: false,
      };
    } catch {
      return { item: { ...item, status: "error" }, needsPassword: false };
    }
  }

  async function submitBulkPassword(password: string) {
    if (!bulk || bulkPassword?.busy) return;
    setBulkPassword((p) => (p ? { ...p, busy: true } : p));
    try {
      await runBulkQueue(bulk, password);
    } finally {
      passwordBusy.current = false;
    }
  }

  /** Saves every ready item; a server conflict marks it a duplicate instead of replacing. */
  async function saveBulk() {
    if (!bulk) return;
    setBulkSaving(true);
    setError(null);
    const updated = [...bulk];
    let saved = 0;
    for (let i = 0; i < updated.length; i++) {
      const item = updated[i];
      if (item.status !== "ok") continue;
      updated[i] = { ...item, status: "saving" };
      setBulk([...updated]);
      const payload: Record<string, unknown> = item.payslip
        ? {
            employer: item.payslip.employer,
            periodFrom: item.payslip.periodFrom,
            periodTo: item.payslip.periodTo,
            totalEarned: item.payslip.totalEarned,
            totalDeducted: item.payslip.totalDeducted,
            netPaid: item.payslip.netPaid,
            source: "pdf",
            fileName: item.file.name,
            lines: item.payslip.concepts.map((c) => ({ name: c.name, quantity: c.quantity, unitValue: c.unitValue, earned: c.earned, deducted: c.deducted })),
            ...saveExtras(item.documentType, item.payslip.netPaid, item.payDate, item.registerIncome, item.account, item.linkChoice),
          }
        : {};
      try {
        const res = await fetch("/api/payslips/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = (await res.json().catch(() => ({}))) as {
          id?: number;
          conflict?: unknown;
          income?: { linked?: boolean; transactionId?: number; error?: string; candidates?: PayslipIncomeMatch[] } | null;
          error?: string;
        };
        if (res.ok && typeof json.id === "number") {
          saved++;
          const attached = await uploadPayslipFile(json.id, item.file);
          const incomeIssue = json.income && typeof json.income.error === "string" ? json.income.error : null;
          updated[i] = {
            ...item,
            status: "saved",
            savedId: json.id,
            income: !incomeIssue && json.income?.transactionId != null
              ? { linked: json.income.linked === true, transactionId: json.income.transactionId }
              : null,
            fileError: !attached,
            incomeError: incomeIssue ?? undefined,
            incomeMatches: incomeIssue === "ambiguous" && json.income?.candidates ? json.income.candidates : item.incomeMatches,
          };
        } else if (json.conflict) {
          // In bulk nothing replaces silently: a repeated period and type is a duplicate.
          updated[i] = { ...item, status: "duplicate" };
        } else {
          updated[i] = { ...item, status: "error" };
        }
      } catch {
        updated[i] = { ...item, status: "error" };
      }
      setBulk([...updated]);
    }
    setBulkSaving(false);
    const needsAttention = updated.some((item) => item.status === "saved" && (item.fileError || item.incomeError));
    if (saved > 0 && !needsAttention) {
      setBulk(null);
      setBulkPassword(null);
    }
    if (saved > 0) router.refresh();
  }

  async function retryBulkFileUpload(key: string) {
    if (!bulk) return;
    const item = bulk.find((entry) => entry.key === key && entry.savedId != null);
    if (!item || item.savedId == null) return;
    const ok = await uploadPayslipFile(item.savedId, item.file);
    setBulk((cur) => (cur ? cur.map((entry) => (entry.key === key ? { ...entry, fileError: !ok } : entry)) : cur));
    if (ok) router.refresh();
  }

  const empty = data.rows.length === 0;
  const yearData = data.years.find((y) => y.year === year);
  const ownAttachable = allRows.some((row) => row.mine && row.files.length === 0);
  const reviewCanRegister = review != null && canRegisterPayslipIncome({ documentType: review.documentType, netPaid: review.payslip.netPaid, payDate: review.payDate });
  const bulkReady = bulk?.filter((item) => item.status === "ok").length ?? 0;
  const bulkPending = bulk?.some((item) => item.status === "reading" || item.status === "needsPassword" || item.status === "wrongPassword") ?? false;
  const bulkNeedsChoice =
    bulk?.some(
      (item) =>
        item.status === "ok" &&
        item.payslip != null &&
        item.documentType === "salary" &&
        item.registerIncome &&
        item.incomeMatches.length > 0 &&
        item.linkChoice == null,
    ) ?? false;

  return (
    <div className="flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12">
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        onChange={(e) => {
          // Copy first: the FileList is live and clearing the input empties it.
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length > 0) onFilesPicked(files);
        }}
      />
      <input
        ref={attachRef}
        type="file"
        accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const rowId = pendingAttachRow.current;
          e.target.value = "";
          pendingAttachRow.current = null;
          if (file && rowId != null) void attachFile(rowId, file);
        }}
      />

      {/* Heading */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="m-0 text-[26px] font-extrabold tracking-[-0.03em] lg:text-[40px]">{t("title")}</h1>
          {!empty && (
            <span className="hidden text-base text-clear-ink-2 lg:inline">
              {t("yearSubtitle", { year, count: data.rows.length, total: totalCount })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {hasOlderYears && (
            <Link
              href="/payslips/historia"
              className={cn(clearButtonVariants({ variant: "surface" }), "max-lg:size-12 max-lg:px-0")}
              aria-label={t("history.link")}
            >
              <IconHistory aria-hidden />
              <span className="max-lg:hidden">{t("history.link")}</span>
            </Link>
          )}
          {!empty && (
            <button
              type="button"
              onClick={() => setBulkEmployerOpen(true)}
              aria-label={t("fixEmployer")}
              title={t("fixEmployer")}
              className={cn(clearButtonVariants({ variant: "surface" }), "max-lg:size-12 max-lg:px-0")}
            >
              <IconBuilding aria-hidden />
              <span className="max-lg:hidden">{t("fixEmployer")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className={clearButtonVariants()}
          >
            {uploading ? <IconLoader2 className="animate-spin" aria-hidden /> : <IconFileUpload aria-hidden />}
            <span>{uploading ? t("uploading") : t("upload")}</span>
          </button>
          <button
            type="button"
            onClick={() => setForm({ edit: null })}
            aria-label={t("manual")}
            title={t("manual")}
            className={cn(clearButtonVariants({ variant: "surface" }), "max-lg:size-12 max-lg:px-0")}
          >
            <IconPencil aria-hidden />
            <span className="max-lg:hidden">{t("manual")}</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-clear-tile bg-clear-warning-fill px-4 py-3 text-sm font-semibold text-clear-ink">
          <span>{t(`errors.${error === "unknown" ? "unknown" : error}`)}</span>
          {pendingAttach && error === "fileAttachFailed" && (
            <button type="button" onClick={() => void retryPendingAttach()} className={clearButtonVariants({ variant: "surface", size: "sm" })}>
              {t("retryFile")}
            </button>
          )}
        </div>
      )}

      {passwordPrompt && (
        <PdfPasswordForm
          fileName={passwordPrompt.fileName}
          wrong={passwordPrompt.wrong}
          busy={passwordPrompt.busy}
          className="rounded-clear-card bg-clear-card p-5 lg:p-6"
          labels={{
            title: tPassword("title"),
            body: tPassword("body"),
            label: tPassword("label"),
            show: tPassword("show"),
            hide: tPassword("hide"),
            submit: tPassword("submit"),
            submitting: tPassword("submitting"),
            cancel: tPassword("cancel"),
            wrong: tPassword("wrong"),
          }}
          onSubmit={submitPassword}
          onCancel={cancelPassword}
        />
      )}

      {empty ? (
        <ClearCard hero className="max-w-[560px] self-start">
          <IconFileText size={28} aria-hidden />
          <h2 className="m-0 text-2xl font-extrabold">{t("emptyTitle")}</h2>
          <p className="m-0 text-sm leading-relaxed opacity-80">{t("emptyBody")}</p>
        </ClearCard>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
          {/* Evolution: pension, health, withholding and net, month by month. */}
          <ClearCard className="xl:col-span-2" aria-label={t("evolutionTitle")}>
            <ClearCardHeader title={t("evolutionTitle")} subtitle={t("evolutionSubtitle", { year })} />
            {data.series.length >= 2 ? (
              <EvolutionChart series={data.series} />
            ) : (
              <p className="m-0 text-sm text-clear-muted">{t("evolutionEmpty")}</p>
            )}
          </ClearCard>

          {/* Year to date: what the income tax return asks about, plus each document type's part. */}
          {yearData && (
            <ClearCard aria-label={t("ytdTitle")}>
              <ClearCardHeader title={t("ytdTitle")} />
              {/* One column on the narrowest phones: two columns truncate the Spanish
                  labels ("Total devengado"…) before their figures. */}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-x-6 gap-y-3 text-sm">
                <YtdRow label={t("net")} value={yearData.net} strong />
                <YtdRow label={t("totalEarned")} value={yearData.earned} />
                <YtdRow label={t("totalDeducted")} value={yearData.deducted} />
                <YtdRow label={t("pension")} value={yearData.pension} />
                <YtdRow label={t("health")} value={yearData.health} />
                <YtdRow label={t("withholding")} value={yearData.withholding} />
                {(Object.keys(yearData.byType) as PayslipDocumentType[])
                  .filter((type) => yearData.byType[type].count > 0 && type !== "salary")
                  .map((type) => (
                    <YtdRow key={type} label={t(`type.${type}`)} value={yearData.byType[type].net} />
                  ))}
              </div>
            </ClearCard>
          )}

          {/* Month by month: every payslip with its earning and deduction lines. */}
          <ClearCard className="lg:col-span-2 xl:col-span-3" aria-label={t("monthsTitle")}>
            <ClearCardHeader title={t("monthsTitle")} subtitle={t("monthsSubtitle")} />
            <div className="-mx-2">
              {data.rows.map((row) => (
                <PayslipRow
                  key={row.id}
                  row={row}
                  open={expanded === row.id}
                  onToggle={() => setExpanded((cur) => (cur === row.id ? null : row.id))}
                  onShare={(shared) => void toggleShare(row, shared)}
                  onEdit={() => editManually(row)}
                  onAttach={() => {
                    pendingAttachRow.current = row.id;
                    attachRef.current?.click();
                  }}
                  onDeleteFile={(fileId) => void removeFile(fileId)}
                  onDelete={() => void remove}
                  periodLabel={periodLabel(row)}
                  monthName={row.month ? monthLabel(row.month) : null}
                />
              ))}
            </div>
          </ClearCard>

          {ownAttachable && (
            <button
              type="button"
              onClick={() => setAttachOpen(true)}
              className={cn(clearButtonVariants({ variant: "surface" }), "self-start")}
            >
              <IconPaperclip aria-hidden />
              {t("attach.title")}
            </button>
          )}
        </div>
      )}

      {/* The review screen: what the PDF parse found, saved only on confirm. */}
      <Dialog open={review != null} onOpenChange={(open) => !open && setReview(null)}>
        <DialogContent
          hideHeaderRow
          title={t("review.title")}
          className="gap-5 pt-7"
          sheetClassName="lg:w-[min(94vw,820px)]"
          footer={
            <ClearDialogFooter>
              <button type="button" onClick={() => setReview(null)} className={clearButtonVariants({ variant: "secondary" })}>
                {t("review.discard")}
              </button>
              <button
                type="button"
                onClick={() => review && void persist(reviewPayload(review), { file: review.file })}
                disabled={saving || (reviewCanRegister && review.documentType === "salary" && review.registerIncome && review.incomeMatches.length > 0 && review.linkChoice == null)}
                className={clearButtonVariants()}
              >
                {saving ? t("saving") : t("review.save")}
              </button>
            </ClearDialogFooter>
          }
        >
          <ClearDialogHeader
            title={t("review.title")}
            subtitle={review?.fileName}
            onClose={() => setReview(null)}
            closeLabel={t("close")}
          />
          {review && (
            <>
              <DocumentTypeSelect
                value={review.documentType}
                onChange={(documentType) =>
                  setReview((cur) => {
                    if (!cur) return cur;
                    const can = canRegisterPayslipIncome({ documentType, netPaid: cur.payslip.netPaid, payDate: cur.payDate });
                    return {
                      ...cur,
                      documentType,
                      registerIncome: can && !incomeRegistrationDisabledBefore(incomeFundingSince, cur.payDate),
                      linkChoice: documentType === "salary" ? cur.linkChoice : null,
                    };
                  })
                }
              />
              <PayslipTable payslip={review.payslip} locale={locale} />
              <IncomeOptions
                payDate={review.payDate}
                onPayDate={(payDate) =>
                  setReview((cur) => {
                    if (!cur) return cur;
                    const can = canRegisterPayslipIncome({ documentType: cur.documentType, netPaid: cur.payslip.netPaid, payDate });
                    return {
                      ...cur,
                      payDate,
                      registerIncome: can && !incomeRegistrationDisabledBefore(incomeFundingSince, payDate),
                    };
                  })
                }
                account={review.account}
                onAccount={(account) => setReview((cur) => (cur ? { ...cur, account } : cur))}
                registerIncome={review.registerIncome && reviewCanRegister}
                onRegisterIncome={(registerIncome) => setReview((cur) => (cur ? { ...cur, registerIncome } : cur))}
                incomeFundingSince={incomeFundingSince}
                accounts={accounts}
                canRegister={reviewCanRegister}
              />
              {review.documentType === "salary" && review.registerIncome && reviewCanRegister && review.incomeMatches.length > 0 && (
                <IncomeMatchPicker
                  idPrefix="review"
                  matches={review.incomeMatches}
                  value={review.linkChoice}
                  onChange={(linkChoice) => setReview((cur) => (cur ? { ...cur, linkChoice } : cur))}
                />
              )}
            </>
          )}
          {review && review.payslip.warnings.length > 0 && (
            <div className="flex flex-col gap-2 rounded-clear-tile bg-clear-warning-fill p-4 text-sm font-semibold text-clear-ink">
              {review.payslip.warnings.map((warning, i) => (
                <p key={i} className="m-0">{warningText(tWarn, warning)}</p>
              ))}
            </div>
          )}
          {review && (
            <button
              type="button"
              onClick={() => {
                setForm({
                  edit: null,
                  preset: review.payslip.concepts,
                  presetEmployer: review.payslip.employer,
                  presetPeriod: [review.payslip.periodFrom, review.payslip.periodTo],
                });
                setReview(null);
              }}
              className={clearButtonVariants({ variant: "ghost" })}
            >
              {t("review.fixManually")}
            </button>
          )}
        </DialogContent>
      </Dialog>

      {/* The bulk review: one row per file, saved together. */}
      {bulk && (
        <BulkReviewDialog
          items={bulk}
          password={bulkPassword}
          readyCount={bulkReady}
          pending={bulkPending}
          needsChoice={bulkNeedsChoice}
          saving={bulkSaving}
          incomeFundingSince={incomeFundingSince}
          accounts={accounts}
          onClose={() => {
            if (bulkSaving) return;
            setBulk(null);
            setBulkPassword(null);
          }}
          onPatch={(key, patch) =>
            setBulk((cur) => (cur ? cur.map((item) => (item.key === key ? { ...item, ...patch } : item)) : cur))
          }
          onRetryFile={(key) => {
            if (!bulk) return;
            const item = bulk.find((i) => i.key === key);
            if (item) void runBulkQueue([item]);
          }}
          onRetryFileUpload={(key) => void retryBulkFileUpload(key)}
          onSubmitPassword={submitBulkPassword}
          onCancelPassword={() => setBulkPassword(null)}
          onSaveAll={() => void saveBulk()}
        />
      )}

      {/* Attach originals to saved payslips that have none, matched by period. */}
      {attachOpen && (
        <AttachFilesDialog
          rows={allRows.filter((row) => row.mine && row.files.length === 0)}
          onClose={() => setAttachOpen(false)}
          onDone={() => {
            setAttachOpen(false);
            router.refresh();
          }}
        />
      )}

      {incomePrompt && (
        <IncomePromptDialog
          prompt={incomePrompt}
          onChoose={(choice) => void resolveIncomePrompt(choice)}
          onClose={() => setIncomePrompt(null)}
        />
      )}

      {form && (
        <ManualPayslipDialog
          form={form}
          saving={saving}
          incomeFundingSince={incomeFundingSince}
          accounts={accounts}
          salary={salary}
          onClose={() => setForm(null)}
          onSave={(payload) => void persist(payload)}
        />
      )}
      {bulkEmployerOpen && <BulkEmployerDialog onClose={() => setBulkEmployerOpen(false)} onSave={setEmployerEverywhere} />}
    </div>
  );
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function YtdRow({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 border-b border-clear-ground pb-2 last:border-b-0">
      <span className={cn("min-w-0 whitespace-normal break-words", strong ? "font-bold" : "text-clear-ink-2")}>{label}</span>
      <span className={cn("shrink-0 tabular-nums", strong ? "text-[17px] font-extrabold" : "font-bold")}>
        <MoneyInline value={value} />
      </span>
    </div>
  );
}

/** Plain formatted money (the app's currency, as everywhere else). */
function MoneyInline({ value }: { value: number }) {
  return <span className="whitespace-nowrap">{formatEur(value)}</span>;
}

/** The document type's label, short for chips. */
function useTypeLabel(): (type: PayslipDocumentType) => string {
  const t = useTranslations("payroll.type");
  return (type: PayslipDocumentType) => t(type);
}

/** A document type chip on a payslip row. */
function TypeChip({ type }: { type: PayslipDocumentType }) {
  const label = useTypeLabel();
  return (
    <ClearChip tone={type === "salary" ? "neutral" : "butter"} className="max-lg:hidden">
      {label(type)}
    </ClearChip>
  );
}

/** The document type picker of the review screen and the manual form. */
function DocumentTypeSelect({ value, onChange, idPrefix = "payslip-type" }: { value: PayslipDocumentType; onChange: (type: PayslipDocumentType) => void; idPrefix?: string }) {
  const t = useTranslations("payroll");
  const label = useTypeLabel();
  const id = `${idPrefix}-select`;
  return (
    <ClearField label={t("documentType")} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as PayslipDocumentType)} className={CLEAR_INPUT_CLASS}>
        {PAYSLIP_DOCUMENT_TYPES.map((type) => (
          <option key={type} value={type}>
            {label(type)}
          </option>
        ))}
      </select>
    </ClearField>
  );
}

/** Chooses between the recorded salary matches the server found, or a new movement. */
function IncomeMatchPicker({
  matches,
  value,
  onChange,
  idPrefix = "income-match",
}: {
  matches: PayslipIncomeMatch[];
  value: number | "new" | null;
  onChange: (value: number | "new" | null) => void;
  idPrefix?: string;
}) {
  const t = useTranslations("payroll.income");
  const id = `${idPrefix}-match`;
  return (
    <ClearField label={t("matchLabel")} htmlFor={id} hint={t("matchHint")}>
      <select
        id={id}
        value={value == null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "new" ? "new" : e.target.value ? Number(e.target.value) : null)}
        className={CLEAR_INPUT_CLASS}
      >
        <option value="">{t("matchChoose")}</option>
        {matches.map((match) => (
          <option key={match.id} value={String(match.id)}>
            {t(match.strength === "near" ? "matchNear" : "matchExact", {
              date: match.date,
              amount: formatEur(match.amount),
              description: match.description,
            })}
          </option>
        ))}
        <option value="new">{t("matchNew")}</option>
      </select>
    </ClearField>
  );
}

/** Asks the owner which recorded movement is the salary (or to create a new one). */
function IncomePromptDialog({
  prompt,
  onChoose,
  onClose,
}: {
  prompt: IncomePrompt;
  onChoose: (choice: number | "new") => void;
  onClose: () => void;
}) {
  const t = useTranslations("payroll.income");
  const locale = useLocale();
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  return (
    <Dialog open onOpenChange={(open) => !open && !prompt.busy && onClose()}>
      <DialogContent hideHeaderRow title={t("promptTitle")} className="gap-5 pt-7">
        <ClearDialogHeader title={t("promptTitle")} subtitle={t("promptBody")} onClose={onClose} closeLabel={t("close")} />
        <div className="flex flex-col gap-2">
          {prompt.candidates.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              disabled={prompt.busy}
              onClick={() => onChoose(candidate.id)}
              className="flex flex-wrap items-center justify-between gap-2 rounded-clear-tile bg-clear-tile p-3 text-left text-sm font-semibold text-clear-ink transition-colors hover:bg-clear-ground disabled:opacity-50"
            >
              <span className="min-w-0 break-words">
                {dateFmt.format(new Date(`${candidate.date}T12:00:00`))} · {candidate.description} · {formatEur(candidate.amount)}
              </span>
              <ClearChip tone={candidate.strength === "near" ? "butter" : "mint"}>
                {t(candidate.strength === "near" ? "matchNearShort" : "matchExactShort")}
              </ClearChip>
            </button>
          ))}
        </div>
        <ClearDialogFooter>
          <button type="button" onClick={onClose} disabled={prompt.busy} className={clearButtonVariants({ variant: "secondary" })}>
            {t("close")}
          </button>
          <button type="button" onClick={() => onChoose("new")} disabled={prompt.busy} className={clearButtonVariants()}>
            {t("matchNew")}
          </button>
        </ClearDialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The pay date, the salary account and the register-income switch of one salary document. */
function IncomeOptions({
  payDate,
  onPayDate,
  account,
  onAccount,
  registerIncome,
  onRegisterIncome,
  incomeFundingSince,
  accounts,
  canRegister = true,
  compact = false,
  idPrefix = "income",
}: {
  payDate: string;
  onPayDate: (payDate: string) => void;
  account: string | null;
  onAccount: (account: string | null) => void;
  registerIncome: boolean;
  onRegisterIncome: (register: boolean) => void;
  incomeFundingSince: string | null;
  accounts: { accountNumber: string; displayName: string | null }[];
  canRegister?: boolean;
  compact?: boolean;
  idPrefix?: string;
}) {
  const t = useTranslations("payroll.income");
  const beforeSince = incomeRegistrationDisabledBefore(incomeFundingSince, payDate || null);
  const className = compact ? "flex flex-wrap items-end gap-3" : "grid gap-4 sm:grid-cols-3";
  return (
    <div className="flex flex-col gap-3 rounded-clear-tile bg-clear-tile p-4">
      <div className={className}>
        <ClearField label={t("payDate")} htmlFor={`${idPrefix}-pay-date`}>
          <input
            id={`${idPrefix}-pay-date`}
            type="date"
            value={payDate}
            onChange={(e) => onPayDate(e.target.value)}
            className={CLEAR_INPUT_CLASS}
          />
        </ClearField>
        <ClearField label={t("account")} htmlFor={`${idPrefix}-account`}>
          <select
            id={`${idPrefix}-account`}
            value={account ?? ""}
            onChange={(e) => onAccount(e.target.value || null)}
            className={CLEAR_INPUT_CLASS}
          >
            <option value="">{t("accountNone")}</option>
            {accounts.map((option) => (
              <option key={option.accountNumber} value={option.accountNumber}>
                {option.displayName ?? option.accountNumber}
              </option>
            ))}
          </select>
        </ClearField>
        <label className="flex items-center gap-2 self-end pb-1 text-sm font-semibold text-clear-ink">
          <ClearSwitch checked={registerIncome && canRegister} onCheckedChange={onRegisterIncome} label={t("register")} disabled={!canRegister} />
          {t("register")}
        </label>
      </div>
      <p className="m-0 text-[13px] leading-relaxed text-clear-ink-2">
        {beforeSince ? t("beforeSinceNote") : t("registerNote")}
      </p>
    </div>
  );
}

/** The cesantías/prima/vacation figures a document carries, when it has any. */
function ExtraFiguresRow({ figures }: { figures: PayslipExtraFigures }) {
  const entries: Array<[keyof PayslipExtraFigures, number | undefined]> = [
    ["cesantias", figures.cesantias],
    ["cesantiasInterest", figures.cesantiasInterest],
    ["prima", figures.prima],
    ["vacaciones", figures.vacaciones],
  ];
  const present = entries.filter(([, value]) => value != null && value !== 0);
  if (present.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-clear-tile bg-clear-butter-fill p-3 text-sm font-semibold text-clear-ink">
      {present.map(([key, value]) => (
        <span key={key}>
          {benefitLabel(key)}: <MoneyInline value={value!} />
        </span>
      ))}
    </div>
  );
}

function benefitLabel(key: keyof PayslipExtraFigures): string {
  switch (key) {
    case "cesantias": return "Cesantías";
    case "cesantiasInterest": return "Intereses de cesantías";
    case "prima": return "Prima";
    case "vacaciones": return "Vacaciones";
  }
}

/** One payslip row in the month list, expanding into its printed concept lines. */
function PayslipRow({
  row,
  open,
  onToggle,
  onShare,
  onEdit,
  onAttach,
  onDeleteFile,
  onDelete,
  periodLabel,
  monthName,
}: {
  row: PayslipRowView;
  open: boolean;
  onToggle: () => void;
  onShare: (shared: boolean) => void;
  onEdit: () => void;
  onAttach: () => void;
  onDeleteFile: (fileId: number) => void;
  onDelete: (removeTransaction: boolean) => void;
  periodLabel: string;
  monthName: string | null;
}) {
  const t = useTranslations("payroll");
  const tFiles = useTranslations("payroll.files");
  const isMine = row.mine;
  const earned = row.lines.filter((l) => l.earned != null);
  const deducted = row.lines.filter((l) => l.deducted != null);
  const createdIncome = row.incomeTransactionId != null && row.incomeCreated;

  return (
    <div>
      <ListRow
        icon={<IconTileForGlyph />}
        onClick={onToggle}
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{row.employer ?? t("noEmployer")}</span>
            <TypeChip type={row.documentType} />
            {!row.shared && isMine && <ClearChip tone="neutral" className="max-lg:hidden">{t("private")}</ClearChip>}
            {!isMine && (
              <ClearChip tone="sky" className="max-lg:hidden">
                {t("sharedBy", { name: row.ownerName })}
              </ClearChip>
            )}
          </span>
        }
        meta={monthName ? `${monthName} · ${periodLabel}` : periodLabel}
        wrapMeta
        trailing={
          <span className="flex shrink-0 items-center gap-2">
            {row.netPaid != null && <Amount value={row.netPaid} className="text-[15px]" />}
            <IconChevronDown aria-hidden className={cn("size-4 text-clear-muted transition-transform", open && "rotate-180")} />
          </span>
        }
        className="cursor-pointer"
      />
      {open && (
        <div className="flex flex-col gap-3 border-b border-clear-ground px-2 pb-4 pt-1 last:border-b-0">
          {isMine ? (
            <div className="flex flex-wrap items-center gap-2">
              <ClearChip tone="neutral">{row.source === "manual" ? t("sourceManual") : t("sourcePdf")}</ClearChip>
              {!row.shared && <ClearChip tone="neutral">{t("private")}</ClearChip>}
              <ClearSwitch
                checked={row.shared}
                onCheckedChange={onShare}
                label={t("shareLabel")}
                className="ml-1"
              />
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2">
                <IconUsersGroup size={16} aria-hidden />
                {t("shareLabel")}
              </span>
              <span className="flex-1" />
              <button type="button" onClick={onEdit} aria-label={t("edit")} className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }))}>
                <IconPencil aria-hidden />
              </button>
              <DeletePayslipButton row={row} onDelete={onDelete} />
            </div>
          ) : (
            <ClearChip tone="sky" className="self-start">
              {t("sharedBy", { name: row.ownerName })}
            </ClearChip>
          )}

          <ExtraFiguresRow figures={row.extraFigures} />

          {row.incomeTransactionId != null && (
            <ClearChip tone={createdIncome ? "mint" : "sky"} className="self-start">
              {createdIncome ? t("income.created") : t("income.linked")}
            </ClearChip>
          )}

          <ConceptTable lines={row.lines} />

          {/* The original PDF: view, download, attach later, delete. It carries the
              employee's ID number — only the owner (or the household, when shared) sees it. */}
          {isMine && (
            <div className="flex flex-col gap-2 rounded-clear-tile bg-clear-tile p-3">
              <p className="m-0 text-[13px] text-clear-ink-2">{tFiles("warning")}</p>
              <div className="flex flex-wrap items-center gap-2">
                {row.files.map((file) => (
                  <FileChip key={file.id} file={file} onDelete={() => onDeleteFile(file.id)} />
                ))}
                <button
                  type="button"
                  onClick={onAttach}
                  className={cn(clearButtonVariants({ variant: "surface", size: "sm" }))}
                >
                  <IconPaperclip aria-hidden />
                  {row.files.length === 0 ? tFiles("attach") : tFiles("attachAnother")}
                </button>
              </div>
              {row.payDate && (
                <p className="m-0 text-[13px] text-clear-ink-2">
                  {t("income.payDateShort")}: {periodDate(row.payDate)}
                </p>
              )}
            </div>
          )}
          {!isMine && row.files.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {row.files.map((file) => (
                <FileChip key={file.id} file={file} onDelete={null} />
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm font-semibold">
            {row.totalEarned != null && (
              <span>
                {t("totalEarned")}: <MoneyInline value={row.totalEarned} />
              </span>
            )}
            {row.totalDeducted != null && (
              <span>
                {t("totalDeducted")}: <MoneyInline value={row.totalDeducted} />
              </span>
            )}
            {row.netPaid != null && (
              <span className="text-clear-ink">
                {t("net")}: <MoneyInline value={row.netPaid} />
              </span>
            )}
          </div>
          {earned.length === 0 && deducted.length === 0 && (
            <p className="m-0 text-sm text-clear-muted">{t("noLines")}</p>
          )}
        </div>
      )}
    </div>
  );

  function periodDate(iso: string) {
    return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${iso}T12:00:00`));
  }
}

/** The delete control of a payslip row: asks about the movement it created, when it did. */
function DeletePayslipButton({ row, onDelete }: { row: PayslipRowView; onDelete: (removeTransaction: boolean) => void }) {
  const t = useTranslations("payroll");
  const [open, setOpen] = useState(false);
  const [removeTransaction, setRemoveTransaction] = useState(false);
  const created = row.incomeTransactionId != null && row.incomeCreated;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={t("delete")} className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }))}>
        <IconTrash aria-hidden />
      </button>
      {open && (
        <Dialog open onOpenChange={(value) => !value && setOpen(false)}>
          <DialogContent hideHeaderRow title={t("deleteTitle")} className="gap-5 pt-7">
            <ClearDialogHeader title={t("deleteTitle")} subtitle={row.employer ?? undefined} onClose={() => setOpen(false)} closeLabel={t("close")} />
            <p className="m-0 text-sm text-clear-ink-2">{t("deleteBody")}</p>
            {created && (
              <label className="flex items-start gap-3 rounded-clear-tile bg-clear-tile p-3 text-sm font-semibold text-clear-ink">
                <ClearSwitch checked={removeTransaction} onCheckedChange={setRemoveTransaction} label={t("deleteIncomeQuestion")} />
                <span className="min-w-0">{t("deleteIncomeQuestion")}</span>
              </label>
            )}
            <ClearDialogFooter>
              <button type="button" onClick={() => setOpen(false)} className={clearButtonVariants({ variant: "secondary" })}>
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onDelete(removeTransaction);
                }}
                className={clearButtonVariants({ variant: "danger" })}
              >
                {t("delete")}
              </button>
            </ClearDialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function IconTileForGlyph() {
  return (
    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-clear-icon bg-clear-tile text-clear-ink-2">
      <IconBuilding size={18} stroke={1.9} aria-hidden />
    </span>
  );
}

/** The printed concept lines: one table, earned and deducted side by side. */
function ConceptTable({ lines }: { lines: PayslipInputLine[] }) {
  const t = useTranslations("payroll");
  if (lines.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-sm">
        <thead>
          <tr className="text-left text-[13px] text-clear-muted">
            <th className="px-2 py-1.5 font-bold">{t("concept")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("quantity")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("unitValue")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("earned")}</th>
            <th className="px-2 py-1.5 text-right font-bold">{t("deducted")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <tr key={i} className="border-t border-clear-ground">
              <td className="px-2 py-1.5 font-semibold">{line.name}</td>
              <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{line.quantity ?? ""}</td>
              <td className="px-2 py-1.5 text-right tabular-nums text-clear-ink-2">{line.unitValue != null ? formatEur(line.unitValue) : ""}</td>
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{line.earned != null ? formatEur(line.earned) : ""}</td>
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-clear-negative">{line.deducted != null ? formatEur(line.deducted) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The review screen's read-only table of what the parser found. */
function PayslipTable({ payslip, locale }: { payslip: ParsedPayslip; locale: string }) {
  const t = useTranslations("payroll");
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });
  const period = payslip.periodFrom && payslip.periodTo
    ? `${dateFmt.format(new Date(`${payslip.periodFrom}T12:00:00`))} – ${dateFmt.format(new Date(`${payslip.periodTo}T12:00:00`))}`
    : t("noPeriod");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-lg font-extrabold">{payslip.employer ?? t("noEmployer")}</span>
        <span className="text-sm text-clear-muted">{period}</span>
      </div>
      <ConceptTable lines={payslip.concepts} />
      <ExtraFiguresRow figures={payslipExtraFigures(payslip.concepts)} />
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-clear-line pt-3 text-sm font-semibold">
        {payslip.totalEarned != null && (
          <span>
            {t("totalEarned")}: <MoneyInline value={payslip.totalEarned} />
          </span>
        )}
        {payslip.totalDeducted != null && (
          <span>
            {t("totalDeducted")}: <MoneyInline value={payslip.totalDeducted} />
          </span>
        )}
        <span className="text-base font-extrabold">
          {t("net")}: {payslip.netPaid != null ? <MoneyInline value={payslip.netPaid} /> : t("unknownNet")}
        </span>
      </div>
    </div>
  );
}

// payslipExtraFigures is imported at the top; pure, so the review screen and the saved
// row read the same figures.

/** The translated text of one parse warning. */
function warningText(t: ReturnType<typeof useTranslations<"payroll.warnings">>, warning: PayslipWarning): string {
  const money = (value: number | undefined) => (value == null ? "" : formatEur(value));
  switch (warning.code) {
    case "periodMissing":
      return t("periodMissing");
    case "totalsMissing":
      return t("totalsMissing");
    case "earnedMismatch":
      return t("earnedMismatch", { expected: money(warning.expected), actual: money(warning.actual) });
    case "deductedMismatch":
      return t("deductedMismatch", { expected: money(warning.expected), actual: money(warning.actual) });
    case "netMismatch":
      return t("netMismatch", { expected: money(warning.expected), actual: money(warning.actual) });
  }
}

// ─── The bulk review dialog (several files at once) ─────────────────────────

function BulkReviewDialog({
  items,
  password,
  readyCount,
  pending,
  needsChoice,
  saving,
  incomeFundingSince,
  accounts,
  onClose,
  onPatch,
  onRetryFile,
  onRetryFileUpload,
  onSubmitPassword,
  onCancelPassword,
  onSaveAll,
}: {
  items: BulkItem[];
  password: { wrong: boolean; busy: boolean; fileName: string | null } | null;
  readyCount: number;
  pending: boolean;
  needsChoice: boolean;
  saving: boolean;
  incomeFundingSince: string | null;
  accounts: { accountNumber: string; displayName: string | null }[];
  onClose: () => void;
  onPatch: (key: string, patch: Partial<BulkItem>) => void;
  onRetryFile: (key: string) => void;
  onRetryFileUpload: (key: string) => void;
  onSubmitPassword: (password: string) => void;
  onCancelPassword: () => void;
  onSaveAll: () => void;
}) {
  const t = useTranslations("payroll");
  const tPassword = useTranslations("pdfPassword");
  const locale = useLocale();
  const dateFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        hideHeaderRow
        title={t("bulk.title")}
        className="gap-5 pt-7"
        sheetClassName="lg:w-[min(94vw,860px)]"
        footer={
          <ClearDialogFooter>
            <button type="button" onClick={onClose} disabled={saving} className={clearButtonVariants({ variant: "secondary" })}>
              {t("cancel")}
            </button>
            <button type="button" onClick={onSaveAll} disabled={readyCount === 0 || pending || needsChoice || saving} className={clearButtonVariants()}>
              {saving ? t("bulk.saving") : t("bulk.saveAll", { count: readyCount })}
            </button>
          </ClearDialogFooter>
        }
      >
        <ClearDialogHeader title={t("bulk.title")} subtitle={t("bulk.subtitle")} onClose={onClose} closeLabel={t("close")} />
        {password && (
          <PdfPasswordForm
            fileName={password.fileName ?? ""}
            wrong={password.wrong}
            busy={password.busy}
            className="rounded-clear-tile bg-clear-tile p-4"
            labels={{
              title: tPassword("bulkTitle"),
              body: tPassword("bulkBody"),
              label: tPassword("label"),
              show: tPassword("show"),
              hide: tPassword("hide"),
              submit: tPassword("submit"),
              submitting: tPassword("submitting"),
              cancel: tPassword("cancel"),
              wrong: tPassword("wrong"),
            }}
            onSubmit={onSubmitPassword}
            onCancel={onCancelPassword}
          />
        )}
        <div className="flex flex-col gap-3">
          {items.map((item) => {
            const canRegister = item.payslip != null && canRegisterPayslipIncome({ documentType: item.documentType, netPaid: item.payslip.netPaid, payDate: item.payDate });
            return (
            <div key={item.key} className="flex flex-col gap-2 rounded-clear-tile bg-clear-tile p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
                  <IconFileText size={16} aria-hidden className="shrink-0 text-clear-ink-2" />
                  <span className="truncate">{item.file.name}</span>
                </span>
                <BulkStatusChip status={item.status} income={item.income ?? null} />
              </div>
              {item.status === "ok" && item.payslip && (
                <div className="flex flex-col gap-3">
                  <span className="text-[13px] text-clear-ink-2">
                    {item.payslip.employer ?? t("noEmployer")} ·{" "}
                    {item.payslip.periodFrom && item.payslip.periodTo
                      ? `${dateFmt.format(new Date(`${item.payslip.periodFrom}T12:00:00`))} – ${dateFmt.format(new Date(`${item.payslip.periodTo}T12:00:00`))}`
                      : t("noPeriod")}
                    {item.payslip.netPaid != null && <> · {t("net")}: <MoneyInline value={item.payslip.netPaid} /></>}
                  </span>
                  <DocumentTypeSelect
                    idPrefix={`bulk-${item.key}`}
                    value={item.documentType}
                    onChange={(documentType) => {
                      const can = item.payslip != null && canRegisterPayslipIncome({ documentType, netPaid: item.payslip.netPaid, payDate: item.payDate });
                      onPatch(item.key, {
                        documentType,
                        registerIncome: can && !incomeRegistrationDisabledBefore(incomeFundingSince, item.payDate),
                        linkChoice: documentType === "salary" ? item.linkChoice : null,
                      });
                    }}
                  />
                  <IncomeOptions
                    idPrefix={`bulk-${item.key}`}
                    compact
                    payDate={item.payDate}
                    onPayDate={(payDate) => {
                      const can = item.payslip != null && canRegisterPayslipIncome({ documentType: item.documentType, netPaid: item.payslip.netPaid, payDate });
                      onPatch(item.key, {
                        payDate,
                        registerIncome: can && !incomeRegistrationDisabledBefore(incomeFundingSince, payDate),
                      });
                    }}
                    account={item.account}
                    onAccount={(account) => onPatch(item.key, { account })}
                    registerIncome={item.registerIncome && canRegister}
                    onRegisterIncome={(registerIncome) => onPatch(item.key, { registerIncome })}
                    incomeFundingSince={incomeFundingSince}
                    accounts={accounts}
                    canRegister={canRegister}
                  />
                  {item.documentType === "salary" && item.registerIncome && canRegister && item.incomeMatches.length > 0 && (
                    <IncomeMatchPicker
                      idPrefix={`bulk-${item.key}`}
                      matches={item.incomeMatches}
                      value={item.linkChoice}
                      onChange={(linkChoice) => onPatch(item.key, { linkChoice })}
                    />
                  )}
                </div>
              )}
              {(item.status === "needsPassword" || item.status === "wrongPassword") && (
                <button type="button" onClick={() => onRetryFile(item.key)} className={cn(clearButtonVariants({ variant: "ghost", size: "sm" }), "self-start")}>
                  {t("bulk.retry")}
                </button>
              )}
              {item.status === "error" && <p className="m-0 text-[13px] text-clear-negative">{t("errors.unknown")}</p>}
              {item.status === "saved" && item.fileError && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="m-0 text-[13px] text-clear-negative">{t("errors.fileAttachFailed")}</p>
                  <button type="button" onClick={() => onRetryFileUpload(item.key)} className={clearButtonVariants({ variant: "surface", size: "sm" })}>
                    {t("retryFile")}
                  </button>
                </div>
              )}
              {item.status === "saved" && item.incomeError && (
                <p className="m-0 text-[13px] text-clear-negative">{t(`errors.${incomeErrorKey(item.incomeError)}`)}</p>
              )}
            </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BulkStatusChip({ status, income }: { status: BulkStatus; income: { linked: boolean } | null }) {
  const t = useTranslations("payroll.bulk");
  if (status === "reading" || status === "saving") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2">
        <IconLoader2 size={15} className="animate-spin" aria-hidden />
        {t(`status.${status}`)}
      </span>
    );
  }
  if (status === "saved") {
    return <ClearChip tone={income?.linked ? "sky" : "mint"}>{income?.linked ? t("status.linked") : t("status.saved")}</ClearChip>;
  }
  const tone = status === "ok" ? "mint" : status === "duplicate" ? "sky" : "rose";
  return <ClearChip tone={tone}>{t(`status.${status}`)}</ClearChip>;
}

// ─── The manual entry / edit form ───────────────────────────────────────────

type FormState = {
  edit: PayslipRowView | null;
  preset?: PayslipInputLine[];
  presetEmployer?: string | null;
  presetPeriod?: [string | null, string | null];
};

function ManualPayslipDialog({
  form,
  saving,
  incomeFundingSince,
  accounts,
  salary,
  onClose,
  onSave,
}: {
  form: FormState;
  saving: boolean;
  incomeFundingSince: string | null;
  accounts: { accountNumber: string; displayName: string | null }[];
  salary: SalaryIncomeContext;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>) => void;
}) {
  const t = useTranslations("payroll.form");
  const parent = useTranslations("payroll");
  const [employer, setEmployer] = useState(form.presetEmployer ?? form.edit?.employer ?? "");
  const [from, setFrom] = useState(form.presetPeriod?.[0] ?? form.edit?.periodFrom ?? "");
  const [to, setTo] = useState(form.presetPeriod?.[1] ?? form.edit?.periodTo ?? "");
  const [documentType, setDocumentType] = useState<PayslipDocumentType>(form.edit?.documentType ?? "salary");
  const [payDate, setPayDate] = useState(form.edit?.payDate ?? "");
  const [registerIncome, setRegisterIncome] = useState(documentType === "salary" && payDate !== "" && !incomeRegistrationDisabledBefore(incomeFundingSince, payDate));
  const [account, setAccount] = useState<string | null>(salary.salaryAccount);
  const [lines, setLines] = useState<DraftLine[]>(() =>
    (form.preset ?? form.edit?.lines ?? []).map((l) => ({
      name: l.name,
      quantity: l.quantity != null ? String(l.quantity) : "",
      unitValue: l.unitValue != null ? String(l.unitValue) : "",
      earned: l.earned != null ? String(l.earned) : "",
      deducted: l.deducted != null ? String(l.deducted) : "",
    })),
  );

  const parsed = useMemo(
    () =>
      lines.map((line) => ({
        name: line.name.trim(),
        quantity: numberFrom(line.quantity),
        unitValue: numberFrom(line.unitValue),
        earned: numberFrom(line.earned),
        deducted: numberFrom(line.deducted),
      })),
    [lines],
  );
  const totalEarned = roundSum(parsed.map((l) => l.earned));
  const totalDeducted = roundSum(parsed.map((l) => l.deducted));
  const net = Math.round((totalEarned - totalDeducted) * 100) / 100;
  const complete = parsed.length > 0 && parsed.every((l) => l.name) && (from || to);
  const canRegister = canRegisterPayslipIncome({ documentType, netPaid: net, payDate });

  function setLine(index: number, patch: Partial<DraftLine>) {
    setLines((cur) => cur.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function save() {
    if (!complete) return;
    const canRegisterIncome = registerIncome && canRegister;
    onSave({
      id: form.edit?.id,
      employer: employer.trim() || null,
      periodFrom: from || null,
      periodTo: to || null,
      totalEarned,
      totalDeducted,
      netPaid: net,
      documentType,
      payDate: payDate || null,
      registerIncome: canRegisterIncome,
      account: canRegisterIncome ? account : undefined,
      source: "manual",
      fileName: form.edit?.fileName ?? null,
      lines: parsed.map((l) => ({ name: l.name, quantity: l.quantity, unitValue: l.unitValue, earned: l.earned, deducted: l.deducted })),
    });
  }

  const ids = `payslip-form-${form.edit?.id ?? "new"}`;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        hideHeaderRow
        title={form.edit ? parent("editTitle") : parent("form.title")}
        className="gap-5 pt-7"
        sheetClassName="lg:w-[min(94vw,860px)]"
        footer={
          <ClearDialogFooter>
            <button type="button" onClick={onClose} className={clearButtonVariants({ variant: "secondary" })}>
              {parent("cancel")}
            </button>
            <button type="button" form={ids} disabled={!complete || saving} className={clearButtonVariants()}>
              {saving ? parent("saving") : t("save")}
            </button>
          </ClearDialogFooter>
        }
      >
        <ClearDialogHeader
          title={form.edit ? parent("editTitle") : parent("form.title")}
          subtitle={form.edit ? t("editSubtitle") : t("subtitle")}
          onClose={onClose}
          closeLabel={parent("close")}
        />
        <form
          id={ids}
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="flex flex-col gap-5 font-clear text-clear-ink"
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <ClearField label={t("employer")} htmlFor={`${ids}-employer`}>
              <input id={`${ids}-employer`} value={employer} onChange={(e) => setEmployer(e.target.value)} className={CLEAR_INPUT_CLASS} autoComplete="off" />
            </ClearField>
            <ClearField label={t("from")} htmlFor={`${ids}-from`}>
              <input id={`${ids}-from`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={CLEAR_INPUT_CLASS} />
            </ClearField>
            <ClearField label={t("to")} htmlFor={`${ids}-to`}>
              <input
                id={`${ids}-to`}
                type="date"
                value={to}
                onChange={(e) => {
                  const next = e.target.value;
                  setTo(next);
                  if (!payDate) {
                    const suggested = lastBusinessDayOfPeriod(next || null) ?? "";
                    setPayDate(suggested);
                    const can = canRegisterPayslipIncome({ documentType, netPaid: net, payDate: suggested });
                    setRegisterIncome(can && !incomeRegistrationDisabledBefore(incomeFundingSince, suggested));
                  }
                }}
                className={CLEAR_INPUT_CLASS}
              />
            </ClearField>
          </div>

          <DocumentTypeSelect
            idPrefix={ids}
            value={documentType}
            onChange={(next) => {
              setDocumentType(next);
              const can = canRegisterPayslipIncome({ documentType: next, netPaid: net, payDate });
              setRegisterIncome(next === "salary" && can && !incomeRegistrationDisabledBefore(incomeFundingSince, payDate));
            }}
          />

          {documentType === "salary" && (
            <IncomeOptions
              idPrefix={ids}
              payDate={payDate}
              onPayDate={(next) => {
                setPayDate(next);
                const can = canRegisterPayslipIncome({ documentType, netPaid: net, payDate: next });
                setRegisterIncome(can && !incomeRegistrationDisabledBefore(incomeFundingSince, next));
              }}
              account={account}
              onAccount={setAccount}
              registerIncome={registerIncome && canRegister}
              onRegisterIncome={setRegisterIncome}
              incomeFundingSince={incomeFundingSince}
              accounts={accounts}
              canRegister={canRegister}
            />
          )}

          <div className="flex flex-col gap-2">
            <div className="hidden items-end gap-2 px-1 text-[13px] font-bold text-clear-ink-2 sm:flex">
              <span className="flex-1">{t("lineName")}</span>
              <span className="w-20">{parent("quantity")}</span>
              <span className="w-32">{parent("unitValue")}</span>
              <span className="w-32">{parent("earned")}</span>
              <span className="w-32">{parent("deducted")}</span>
              <span className="size-9" aria-hidden />
            </div>
            {lines.map((line, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <input
                  value={line.name}
                  onChange={(e) => setLine(i, { name: e.target.value })}
                  aria-label={t("lineName")}
                  placeholder={t("lineName")}
                  className={cn(CLEAR_INPUT_CLASS, "min-w-0 flex-1")}
                  autoComplete="off"
                />
                <input
                  value={line.quantity}
                  onChange={(e) => setLine(i, { quantity: e.target.value })}
                  inputMode="decimal"
                  aria-label={parent("quantity")}
                  className={cn(CLEAR_INPUT_CLASS, "w-20 shrink-0 text-right")}
                  autoComplete="off"
                />
                <MoneyCell id={`${ids}-unit-${i}`} value={line.unitValue} onChange={(value) => setLine(i, { unitValue: value })} label={parent("unitValue")} />
                <MoneyCell id={`${ids}-earned-${i}`} value={line.earned} onChange={(value) => setLine(i, { earned: value })} label={parent("earned")} />
                <MoneyCell id={`${ids}-deducted-${i}`} value={line.deducted} onChange={(value) => setLine(i, { deducted: value })} label={parent("deducted")} />
                <button
                  type="button"
                  aria-label={t("removeLine")}
                  onClick={() => setLines((cur) => (cur.length > 1 ? cur.filter((_, j) => j !== i) : cur))}
                  disabled={lines.length <= 1}
                  className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }))}
                >
                  <IconTrash aria-hidden />
                </button>
              </div>
            ))}
            <button type="button" onClick={() => setLines((cur) => [...cur, emptyDraftLine()])} className={cn(clearButtonVariants({ variant: "surface", size: "sm" }), "self-start")}>
              <IconPlus aria-hidden />
              {t("addLine")}
            </button>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-clear-line pt-3 text-sm font-semibold">
            <span>
              {parent("totalEarned")}: <MoneyInline value={totalEarned} />
            </span>
            <span>
              {parent("totalDeducted")}: <MoneyInline value={totalDeducted} />
            </span>
            <span className="text-base font-extrabold">
              {parent("net")}: <MoneyInline value={net} />
            </span>
          </div>
          <p className="m-0 text-[13px] text-clear-muted">{documentType === "salary" ? t("totalsNoteSalary") : t("totalsNote")}</p>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A money cell of the manual form: the shared formatting, read back by parseMoneyInput. */
function MoneyCell({ id, value, onChange, label }: { id: string; value: string; onChange: (value: string) => void; label: string }) {
  return (
    <div className="w-32 shrink-0" aria-hidden>
      <MoneyClearInput id={id} aria-label={label} value={value} onChange={onChange} allowNegative={false} className="h-12 text-right" />
    </div>
  );
}

function numberFrom(raw: string): number | null {
  const value = parseMoneyInput(raw, { allowExpressions: false, allowNegative: false });
  return value == null ? null : Math.round(value * 100) / 100;
}

function roundSum(values: Array<number | null>): number {
  const sum = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
  return Math.round(sum * 100) / 100;
}

function BulkEmployerDialog({ onClose, onSave }: { onClose: () => void; onSave: (employer: string) => Promise<boolean> }) {
  const t = useTranslations("payroll");
  const [employer, setEmployer] = useState("");
  const [busy, setBusy] = useState(false);
  const id = "payslip-bulk-employer";
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent hideHeaderRow title={t("fixEmployer")} className="gap-5 pt-7">
        <ClearDialogHeader title={t("fixEmployerTitle")} subtitle={t("fixEmployerSubtitle")} onClose={onClose} closeLabel={t("close")} />
        <form
          id={id}
          className="flex flex-col gap-4 font-clear text-clear-ink"
          onSubmit={(e) => {
            e.preventDefault();
            const name = employer.trim();
            if (!name || busy) return;
            setBusy(true);
            void onSave(name).finally(() => setBusy(false));
          }}
        >
          <ClearField label={t("form.employer")} htmlFor={`${id}-input`}>
            <input
              id={`${id}-input`}
              value={employer}
              onChange={(e) => setEmployer(e.target.value)}
              className={CLEAR_INPUT_CLASS}
              autoComplete="off"
              autoFocus
            />
          </ClearField>
        </form>
        <ClearDialogFooter>
          <button type="button" onClick={onClose} disabled={busy} className={clearButtonVariants({ variant: "secondary" })}>
            {t("cancel")}
          </button>
          <button type="submit" form={id} disabled={!employer.trim() || busy} className={clearButtonVariants()}>
            {busy ? t("saving") : t("form.save")}
          </button>
        </ClearDialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── The evolution chart (Clear style, like the net-worth trend) ────────────

const SERIES = [
  { key: "net", stroke: "stroke-clear-ink" },
  { key: "pension", stroke: "stroke-clear-mint-ink" },
  { key: "health", stroke: "stroke-clear-sky-ink" },
  { key: "withholding", stroke: "stroke-clear-ember" },
] as const;

function EvolutionChart({ series }: { series: EvolutionPoint[] }) {
  const t = useTranslations("payroll");
  const locale = useLocale();
  const [hover, setHover] = useState<number | null>(null);

  const monthFmt = new Intl.DateTimeFormat(locale, { month: "short" });
  const monthLongFmt = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });

  const count = series.length;
  if (count < 2) return null;
  const px = (i: number) => (i / (count - 1)) * 100;
  // The hover hit target per month: one step wide, half a step each side, clamped
  // at the ends so it never sticks out of the card.
  const zone = 100 / (count - 1);
  const halfZone = zone / 2;

  const values = series.flatMap((p) => [p.net ?? 0, p.pension, p.health, p.withholding]).filter((v): v is number => v != null);
  const lo = Math.min(...values, 0);
  let hi = Math.max(...values, 1);
  if (hi - lo < 1) hi = lo + 1;
  const dMin = lo - (hi - lo) * 0.1;
  const dMax = hi + (hi - lo) * 0.15;
  const py = (v: number) => (1 - (v - dMin) / (dMax - dMin)) * 100;

  const point = (key: "net" | "pension" | "health" | "withholding", i: number) => {
    const value = series[i][key];
    return value == null ? null : `${px(i)},${py(value)}`;
  };
  const line = (key: "net" | "pension" | "health" | "withholding") =>
    series.map((_, i) => point(key, i)).filter((p): p is string => p != null).join(" ");

  const xEvery = Math.ceil(count / 7);
  const hovered = hover != null ? series[hover] : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-clear-ink-2">
            <span aria-hidden className={cn("inline-block size-2.5 rounded-full", seriesDot(s.key))} />
            {t(s.key)}
          </span>
        ))}
      </div>
      <div role="img" aria-label={t("chartDescription")} className="flex h-[190px] min-h-0 gap-2">
        <div className="relative min-h-0 flex-1">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
            <line x1="0" x2="100" y1="100" y2="100" className="stroke-clear-line" vectorEffect="non-scaling-stroke" />
            {SERIES.map((s) => (
              <polyline
                key={s.key}
                points={line(s.key)}
                fill="none"
                className={s.stroke}
                strokeWidth={s.key === "net" ? 2.5 : 1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hovered && (
              <line x1={px(hover!)} x2={px(hover!)} y1="0" y2="100" className="stroke-clear-muted" strokeOpacity="0.6" vectorEffect="non-scaling-stroke" />
            )}
          </svg>
          {series.map((p, i) => (
            <button
              key={p.month}
              type="button"
              aria-label={`${monthLongFmt.format(new Date(`${p.month}-15T12:00:00`))}: ${([["net", p.net], ["pension", p.pension], ["health", p.health], ["withholding", p.withholding]] as const).map(([k, v]) => `${t(k)} ${v != null ? formatEur(v) : "—"}`).join(", ")}`}
              className="absolute inset-y-0 cursor-pointer bg-transparent outline-none"
              // One zone per point, clamped to the plot so the end months' hit targets
              // never stick out of the card (that would widen the page on a phone).
              style={{ left: `${Math.max(0, Math.min(px(i) - halfZone, 100 - zone)).toFixed(2)}%`, width: `${zone.toFixed(2)}%` }}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onBlur={() => setHover(null)}
            />
          ))}
          {hovered && hover != null && (
            <div
              className={cn(
                "pointer-events-none absolute top-0 z-10 flex min-w-44 flex-col gap-1 rounded-clear-row bg-clear-card p-3 shadow-clear-dialog",
                hover < count / 4 ? "left-0" : hover > count * 0.75 ? "right-0" : "left-1/2 -translate-x-1/2",
              )}
              style={hover > count / 4 && hover <= count * 0.75 ? { left: `${px(hover)}%` } : undefined}
            >
              <span className="text-xs font-bold text-clear-muted">{monthLongFmt.format(new Date(`${hovered.month}-15T12:00:00`))}</span>
              {([["net", hovered.net], ["pension", hovered.pension], ["health", hovered.health], ["withholding", hovered.withholding]] as const).map(([key, value]) =>
                value != null ? (
                  <span key={key} className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="font-semibold text-clear-ink-2">{t(key)}</span>
                    <span className="font-bold tabular-nums">{formatEur(value)}</span>
                  </span>
                ) : null,
              )}
            </div>
          )}
        </div>
      </div>
      <div aria-hidden className="relative h-4 text-xs text-clear-muted">
        {series.map((p, i) =>
          i % xEvery === 0 ? (
            <span
              key={p.month}
              className="absolute whitespace-nowrap"
              style={{ left: `${px(i)}%`, transform: i === 0 ? undefined : i === count - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
            >
              {monthFmt.format(new Date(`${p.month}-15T12:00:00`))}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}

function seriesDot(key: "net" | "pension" | "health" | "withholding"): string {
  switch (key) {
    case "net": return "bg-clear-ink";
    case "pension": return "bg-clear-mint-ink";
    case "health": return "bg-clear-sky-ink";
    case "withholding": return "bg-clear-ember";
  }
}
