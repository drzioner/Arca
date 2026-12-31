// Receipt digitization: reads the stored receipt photo through the local vision model,
// parses its text deterministically, fills known EAN names from the local product
// catalog and optionally cleans up printed product names. Receipt photos and full OCR
// transcripts never leave this server: name cleanup may use the configured AI provider
// only when the opt-in `receiptNames` feature is explicitly enabled for a remote provider.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { productCatalog } from "@/db/schema";
import {
  effectiveFeatures,
  generateJson,
  getAiSettings,
  getLocalTextConfig,
  getReceiptScanConfig,
  isProviderConfigured,
  isRemoteAiSettings,
  type AiSettings,
} from "@/lib/ai-provider";
import type { AiError, AiSchema } from "@/lib/ai-schema";
import { parseJsonAnswer } from "@/lib/ai-schema";
import { getReceiptsDir, receiptFilenameFromUrl } from "@/lib/data-dir";
import { chatCompletion, type LocalAiConfig } from "@/lib/openai-compatible";
import {
  catalogScopeForEan,
  checkReceiptMismatch,
  formatRawProductName,
  isPlausibleCleanupName,
  normalizeEan,
  parseReceiptTranscript,
  redactReceiptHeader,
  validateReceiptItems,
  type ParsedReceiptItem,
  type ReceiptChain,
  type ReceiptMismatch,
} from "@/lib/receipt-items-parser";

const SCAN_TIMEOUT_MS = 180_000;
/** The text model loads right after the vision one finished, so it needs more room. */
const CLEANUP_TIMEOUT_MS = 60_000;
const CLEANUP_BATCH_SIZE = 40;
const MAX_TOKENS = 2048;

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export type DigitizeError = AiError | "pdfNotSupportedYet" | "receiptMissing" | "badType";

export type CleanupSource = "remote" | "local" | null;

export type DigitizeResult =
  | {
      ok: true;
      chain: ReceiptChain;
      declaredTotal: number | null;
      declaredTax: number | null;
      expectedTotal: number | null;
      itemsSum: number;
      diff: number | null;
      sumMatches: boolean | null;
      ocrModel: string;
      cleanupUsed: boolean;
      cleanupSource: CleanupSource;
      mismatch: ReceiptMismatch;
      items: ParsedReceiptItem[];
    }
  | { ok: false; error: DigitizeError; model?: string };

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

function asRecordArray(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) return value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null);
  if (value && typeof value === "object") {
    const nested = (value as { items?: unknown }).items;
    if (Array.isArray(nested)) return nested.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null);
  }
  return null;
}

/**
 * Strict schemas verified live on `qwen3.5:2b-q4_K_M`: with plain `json_object` that model
 * answers cleanup with `{"0": "..."}` maps instead of the requested array; `json_schema`
 * returns the exact shape.
 */
const CLEANUP_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "cleaned_names",
    strict: true,
    schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { i: { type: "integer" }, name: { type: "string" } },
            required: ["i", "name"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
  },
};

const EXTRACTION_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    name: "extracted_items",
    strict: true,
    schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              rawName: { type: "string" },
              quantity: { type: "number" },
              unit: { type: ["string", "null"] },
              unitPrice: { type: ["number", "null"] },
              total: { type: "number" },
            },
            required: ["rawName", "quantity", "unit", "unitPrice", "total"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
  },
};

async function askLocalModelJson(
  config: LocalAiConfig,
  system: string,
  user: string,
  responseFormat: Record<string, unknown>,
): Promise<unknown | null> {
  const result = await chatCompletion(
    config,
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    responseFormat,
    CLEANUP_TIMEOUT_MS,
    // Mechanical JSON work (cleaning names, extracting lines as a fallback): the model doesn't need to think about it.
    { maxTokens: MAX_TOKENS, reasoningEffort: "none" },
  );
  if (!result.ok) return null;
  const parsed = parseJsonAnswer(result.text);
  return parsed.ok ? parsed.value : null;
}

async function loadCatalogNames(
  items: ParsedReceiptItem[],
  ctx: { merchant?: string | null; description?: string | null },
): Promise<Map<string, string>> {
  const eans = [...new Set(items.map((item) => item.eanCode).filter((ean): ean is string => !!ean))];
  if (eans.length === 0) return new Map();
  const rows = await db
    .select({
      scope: productCatalog.scope,
      eanCode: productCatalog.eanCode,
      productName: productCatalog.productName,
    })
    .from(productCatalog)
    .where(inArray(productCatalog.eanCode, eans));
  const byPair = new Map(rows.map((row) => [`${row.scope}|${row.eanCode}`, row.productName]));
  const result = new Map<string, string>();
  for (const ean of eans) {
    const name = byPair.get(`${catalogScopeForEan(ean, ctx)}|${ean}`);
    if (name) result.set(ean, name);
  }
  return result;
}

const CLEANUP_SYSTEM_PROMPT =
  "You clean grocery product names from Colombian receipts. Fix OCR typos and expand common abbreviations into natural Spanish product names in normal sentence-case capitalization (for example LECDE DESAC -> Leche deslactosada, QUESO MZRLL TJ C -> Queso mozzarella, PAPEL ALUMI SM J -> Papel aluminio, DORITOS MEGAQU -> Doritos megaqueso, M TOMAT CH -> Tomate chonto). Never substitute a product with a different word or a generic category (for example CAMARON -> Camarón, never Carne or Mariscos); every distinctive word printed in the name must still be recognizable in your answer. If you are unsure of an abbreviation, keep the printed word in natural Spanish capitalization. Answer with JSON only: an object with key items holding an array of objects with keys i (the given index) and name (the clean product name, at most 120 characters).";

const CLEANUP_AI_SCHEMA: AiSchema = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { i: { type: "INTEGER" }, name: { type: "STRING" } },
        required: ["i", "name"],
      },
    },
  },
  required: ["items"],
};

type CleanupTarget = { item: ParsedReceiptItem; index: number };

function cleanupTargets(items: ParsedReceiptItem[], catalog: Map<string, string>): CleanupTarget[] {
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !(item.eanCode && catalog.has(item.eanCode)));
}

/** Removes long digit runs (barcodes, CUFE pieces, identifiers) before any remote cleanup. */
function sanitizeRawNameForRemote(rawName: string): string {
  return rawName.replace(/\d{4,}/g, "").replace(/\s+/g, " ").trim();
}

function applyCleanupRows(
  items: ParsedReceiptItem[],
  batch: CleanupTarget[],
  value: unknown,
): boolean {
  const rows = asRecordArray(value);
  if (!rows) return false;
  let applied = false;
  for (const row of rows) {
    const index = typeof row.i === "number" ? row.i : Number(row.i);
    if (!Number.isInteger(index)) continue;
    const target = items[index];
    if (!target) continue;
    if (!batch.some((entry) => entry.index === index)) continue;
    if (typeof row.name !== "string") continue;
    const name = row.name.trim();
    if (!isPlausibleCleanupName(target.rawName, name)) {
      target.productName = formatRawProductName(target.rawName);
      continue;
    }
    target.productName = name;
    applied = true;
  }
  return applied;
}

async function cleanNamesWithLocalModel(
  config: LocalAiConfig,
  items: ParsedReceiptItem[],
  catalog: Map<string, string>,
): Promise<boolean> {
  const targets = cleanupTargets(items, catalog);
  if (targets.length === 0) return false;

  let applied = false;
  for (let offset = 0; offset < targets.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = targets.slice(offset, offset + CLEANUP_BATCH_SIZE);
    const payload = batch.map(({ item, index }) => ({ i: index, rawName: item.rawName }));
    const value = await askLocalModelJson(
      config,
      CLEANUP_SYSTEM_PROMPT,
      JSON.stringify(payload),
      CLEANUP_RESPONSE_FORMAT,
    );
    if (applyCleanupRows(items, batch, value)) applied = true;
  }
  return applied;
}

/** Opt-in remote name cleanup: only `{ i, rawName }` with long digit runs stripped. */
async function cleanNamesWithRemoteProvider(
  items: ParsedReceiptItem[],
  catalog: Map<string, string>,
): Promise<boolean> {
  const targets = cleanupTargets(items, catalog);
  if (targets.length === 0) return false;

  let applied = false;
  for (let offset = 0; offset < targets.length; offset += CLEANUP_BATCH_SIZE) {
    const batch = targets.slice(offset, offset + CLEANUP_BATCH_SIZE);
    const payload = batch.map(({ item, index }) => ({ i: index, rawName: sanitizeRawNameForRemote(item.rawName) }));
    const result = await generateJson<unknown>(
      { system: CLEANUP_SYSTEM_PROMPT, user: JSON.stringify(payload) },
      CLEANUP_AI_SCHEMA,
      undefined,
      { timeoutMs: CLEANUP_TIMEOUT_MS },
    );
    if (!result.ok) continue;
    if (applyCleanupRows(items, batch, result.value)) applied = true;
  }
  return applied;
}

/**
 * Where receipt name cleanup may run, from the saved `receiptNames` switch: ON with a
 * remote provider (a remote preset, or a "local" entry pointing at a public host) sends
 * the printed names there; ON with the user's own local server runs the local text
 * model. OFF — the default on remote providers, or switched off by hand — means no
 * cleanup at all, never a silent local fallback. The fallback line extraction is not
 * part of this decision: it only reads the redacted transcript on this server and stays
 * strictly local.
 */
export function receiptNameCleanupPlan(
  settings: AiSettings,
  localTextConfig: LocalAiConfig | null,
): "remote" | "local" | null {
  if (!settings.enabled || !isProviderConfigured(settings)) return null;
  if (!effectiveFeatures(settings).receiptNames) return null;
  if (isRemoteAiSettings(settings)) return "remote";
  return localTextConfig ? "local" : null;
}

async function extractItemsWithLocalModel(
  config: LocalAiConfig,
  redactedTranscript: string,
): Promise<ParsedReceiptItem[]> {
  const value = await askLocalModelJson(
    config,
    "You read a Colombian receipt transcript and extract its purchased line items. Answer with JSON only: an object with key items holding an array of objects with keys rawName (product name as printed), quantity (number), unit (string or null), unitPrice (number or null) and total (number). Never invent items or change amounts.",
    redactedTranscript,
    EXTRACTION_RESPONSE_FORMAT,
  );
  const rows = asRecordArray(value);
  if (!rows) return [];

  const items: ParsedReceiptItem[] = [];
  for (const row of rows) {
    const rawName = typeof row.rawName === "string" ? row.rawName.replace(/\s+/g, " ").trim() : "";
    const total = typeof row.total === "number" ? row.total : Number(row.total);
    if (!rawName || !Number.isFinite(total) || total < 0) continue;
    const quantityRaw = typeof row.quantity === "number" ? row.quantity : Number(row.quantity ?? 1);
    const quantity = Number.isFinite(quantityRaw) && quantityRaw > 0 ? quantityRaw : 1;
    const unitPriceRaw = row.unitPrice === null || row.unitPrice === undefined ? null : Number(row.unitPrice);
    const unitPrice = unitPriceRaw != null && Number.isFinite(unitPriceRaw) && unitPriceRaw >= 0 ? unitPriceRaw : null;
    const unit = typeof row.unit === "string" && row.unit.trim() ? row.unit.trim().slice(0, 8).toUpperCase() : null;
    items.push({
      eanCode: normalizeEan(typeof row.eanCode === "string" ? row.eanCode : null),
      rawName,
      productName: rawName,
      quantity,
      unit,
      unitPrice,
      discount: 0,
      total: Math.round((total + Number.EPSILON) * 100) / 100,
      taxRate: null,
      needsReview: false,
      reviewReason: null,
    });
  }
  return items;
}

export async function digitizeReceipt(input: {
  receiptUrl: string;
  txAmount: number | null;
  txMerchant?: string | null;
  txDescription?: string | null;
}): Promise<DigitizeResult> {
  const filename = receiptFilenameFromUrl(input.receiptUrl);
  if (!filename) return { ok: false, error: "receiptMissing" };

  const ext = extensionOf(filename);
  if (ext === "pdf") return { ok: false, error: "pdfNotSupportedYet" };
  const mime = MIME_BY_EXTENSION[ext];
  if (!mime) return { ok: false, error: "badType" };

  const receiptsDir = path.resolve(getReceiptsDir());
  const filePath = path.resolve(receiptsDir, filename);
  if (!filePath.startsWith(`${receiptsDir}${path.sep}`)) return { ok: false, error: "receiptMissing" };

  let bytes: Buffer;
  try {
    bytes = await readFile(filePath);
  } catch {
    return { ok: false, error: "receiptMissing" };
  }

  const config = await getReceiptScanConfig();
  if (!config) return { ok: false, error: "notConfigured" };

  const base64 = bytes.toString("base64");
  const result = await chatCompletion(
    config,
    [
      {
        role: "user",
        content: [
          { type: "text", text: "Text Recognition:" },
          { type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } },
        ],
      },
    ],
    null,
    SCAN_TIMEOUT_MS,
    { maxTokens: MAX_TOKENS },
  );
  if (!result.ok) return { ok: false, error: result.error, model: config.model };

  const transcript = result.text;
  const parsed = parseReceiptTranscript(transcript, { expectedTotal: input.txAmount });
  const mismatch = checkReceiptMismatch({
    chain: parsed.chain,
    declaredTotal: parsed.declaredTotal,
    expectedTotal: input.txAmount ?? null,
    merchant: input.txMerchant ?? null,
    description: input.txDescription ?? null,
  });
  const ocrModel = config.model;
  const cleanupConfig = await getLocalTextConfig();

  if (parsed.items.length === 0) {
    if (!cleanupConfig) {
      return {
        ok: true,
        chain: parsed.chain,
        declaredTotal: parsed.declaredTotal,
        declaredTax: parsed.declaredTax,
        expectedTotal: parsed.expectedTotal,
        itemsSum: parsed.itemsSum,
        diff: parsed.diff,
        sumMatches: parsed.sumMatches,
        ocrModel,
        cleanupUsed: false,
        cleanupSource: null,
        mismatch,
        items: parsed.items,
      };
    }
    const extracted = await extractItemsWithLocalModel(cleanupConfig, redactReceiptHeader(transcript));
    if (extracted.length === 0) {
      return {
        ok: true,
        chain: parsed.chain,
        declaredTotal: parsed.declaredTotal,
        declaredTax: parsed.declaredTax,
        expectedTotal: parsed.expectedTotal,
        itemsSum: parsed.itemsSum,
        diff: parsed.diff,
        sumMatches: parsed.sumMatches,
        ocrModel,
        cleanupUsed: false,
        cleanupSource: null,
        mismatch,
        items: parsed.items,
      };
    }
    const validated = validateReceiptItems(extracted, {
      chain: parsed.chain,
      declaredTotal: parsed.declaredTotal,
      declaredTax: parsed.declaredTax,
      expectedTotal: input.txAmount ?? null,
    });
    return {
      ok: true,
      chain: validated.chain,
      declaredTotal: validated.declaredTotal,
      declaredTax: validated.declaredTax,
      expectedTotal: validated.expectedTotal,
      itemsSum: validated.itemsSum,
      diff: validated.diff,
      sumMatches: validated.sumMatches,
      ocrModel,
      cleanupUsed: true,
      cleanupSource: "local",
      mismatch,
      items: validated.items,
    };
  }

  const items = parsed.items.map((item) => ({ ...item }));
  // Same scope as PUT /api/transactions/[id]/items and migrateProductCatalogScope: the
  // saved transaction merchant/description decide where the in-store EAN lives, never
  // the chain parsed from this one receipt.
  const catalog = await loadCatalogNames(items, {
    merchant: input.txMerchant,
    description: input.txDescription,
  });
  for (const item of items) {
    if (!item.eanCode) continue;
    const known = catalog.get(item.eanCode);
    if (known) item.productName = known;
  }

  const settings = await getAiSettings();
  const cleanupPlan = receiptNameCleanupPlan(settings, cleanupConfig);

  let cleanupUsed = false;
  let cleanupSource: CleanupSource = null;
  if (cleanupPlan === "remote") {
    cleanupUsed = await cleanNamesWithRemoteProvider(items, catalog);
    if (cleanupUsed) cleanupSource = "remote";
  } else if (cleanupPlan === "local" && cleanupConfig) {
    cleanupUsed = await cleanNamesWithLocalModel(cleanupConfig, items, catalog);
    if (cleanupUsed) cleanupSource = "local";
  }

  return {
    ok: true,
    chain: parsed.chain,
    declaredTotal: parsed.declaredTotal,
    declaredTax: parsed.declaredTax,
    expectedTotal: parsed.expectedTotal,
    itemsSum: parsed.itemsSum,
    diff: parsed.diff,
    sumMatches: parsed.sumMatches,
    ocrModel,
    cleanupUsed,
    cleanupSource,
    mismatch,
    items,
  };
}
