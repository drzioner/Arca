"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { getCurrentUser } from "@/lib/auth";
import {
  generateJson,
  getAiSettings,
  isAiFeatureOn,
  isProviderConfigured,
  saveAiSettings,
  toAiSettingsView,
  type AiError,
  type AiSchema,
} from "@/lib/ai-provider";
import { listModels } from "@/lib/gemini";
import { listLocalModels, LOCAL_TEST_TIMEOUT_MS, normalizeBaseUrl } from "@/lib/openai-compatible";
import {
  AI_FEATURE_KEYS,
  cloudflareModel,
  isCloudflareAccountId,
  OPENCODE_GO_DEFAULT_MODEL,
  type AiFeatureKey,
  type AiProvider,
  type AiSettingsView,
  type SaveAiSettingsInput,
} from "@/lib/ai-shared";
import { suggestCategories, summarizePeriod, type PeriodSummary, type SummaryFacts } from "@/lib/ai-features";
import { aiPicksFor } from "@/lib/ai-category-picks";
import { generateMonthlyReview, loadMonthlyReviewPreview } from "@/lib/monthly-review-data";
import type { MonthlyReviewPreview, MonthlyReviewView } from "@/lib/monthly-review";

// Server actions behind Settings › AI, Needs review's "Ask AI", the Insights summary,
// and the opt-in monthly AI review. API keys only ever travel from the browser to here
// (when typed), never back.
// Settings › AI is app-wide and makes the server call out (Google, OpenCode Go,
// Cloudflare, or the address typed), so changing, listing and testing it is admin-only; everyone may read
// it and use the features it switches on.

type Failure = { error: AiError | "signedOut" | "badAddress" | "badAccountId" | "denied" };

async function adminOnly(): Promise<Failure | null> {
  const user = await getCurrentUser();
  if (!user) return { error: "signedOut" };
  return user.isAdmin ? null : { error: "denied" };
}

const text = (value: unknown) => (typeof value === "string" ? value : null);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function parseProvider(value: unknown): AiProvider {
  if (value === "local") return "local";
  if (value === "opencode") return "opencode";
  if (value === "cloudflare") return "cloudflare";
  return "gemini";
}

export async function getAiSettingsAction(): Promise<AiSettingsView | Failure> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  return toAiSettingsView(await getAiSettings());
}

export async function saveAiSettingsAction(input: SaveAiSettingsInput): Promise<AiSettingsView | Failure> {
  const denied = await adminOnly();
  if (denied) return denied;
  // Only the known fields, with strict runtime checks: a server action takes whatever the browser sends.
  const key = (value: unknown) => (value === undefined ? undefined : text(value));
  const features: Partial<Record<AiFeatureKey, boolean | null>> = {};
  if (input?.features && typeof input.features === "object") {
    const raw = input.features as Record<string, unknown>;
    for (const featureKey of AI_FEATURE_KEYS) {
      if (!(featureKey in raw)) continue;
      if (raw[featureKey] === null) features[featureKey] = null;
      else if (typeof raw[featureKey] === "boolean") features[featureKey] = raw[featureKey];
    }
  }
  const result = await saveAiSettings({
    provider: parseProvider(input?.provider),
    enabled: input?.enabled === true,
    gemini: { apiKey: key(input?.gemini?.apiKey), model: text(input?.gemini?.model) },
    local: {
      baseUrl: text(input?.local?.baseUrl),
      model: text(input?.local?.model),
      visionModel: text(input?.local?.visionModel),
      apiKey: key(input?.local?.apiKey),
    },
    opencode: input?.opencode
      ? {
          apiKey: key(input.opencode.apiKey),
          model: text(input.opencode.model) ?? OPENCODE_GO_DEFAULT_MODEL,
        }
      : undefined,
    cloudflare: input?.cloudflare
      ? {
          apiKey: key(input.cloudflare.apiKey),
          accountId: key(input.cloudflare.accountId),
          model: text(input.cloudflare.model),
        }
      : undefined,
    features,
  });
  if (!result.ok) return { error: result.error };
  // Needs review, Insights and the receipt-scan buttons follow these settings.
  revalidatePath("/", "layout");
  return toAiSettingsView(await getAiSettings());
}

/**
 * The local server's address and key to try: the typed ones, else the saved ones. A saved
 * key is only sent to the saved address, never to a new one typed in the form.
 */
async function localConnection(input: { baseUrl?: unknown; apiKey?: unknown }): Promise<{ baseUrl: string; apiKey: string | null } | Failure> {
  const saved = (await getAiSettings()).local;
  const typed = text(input.baseUrl)?.trim();
  const baseUrl = typed ? normalizeBaseUrl(typed) : saved.baseUrl;
  if (typed && !baseUrl) return { error: "badAddress" };
  if (!baseUrl) return { error: "notConfigured" };
  const typedKey = text(input.apiKey)?.trim();
  return { baseUrl, apiKey: typedKey || (baseUrl === saved.baseUrl ? saved.apiKey : null) };
}

export type ListModelsInput = { provider: "gemini"; apiKey?: string } | { provider: "local"; baseUrl?: string; apiKey?: string };

/** The models a provider offers, with the typed settings, else the saved ones. */
export async function listAiModelsAction(input: ListModelsInput): Promise<{ models: string[] } | Failure> {
  const denied = await adminOnly();
  if (denied) return denied;
  if (input?.provider === "local") {
    const connection = await localConnection(input);
    if ("error" in connection) return connection;
    const result = await listLocalModels(connection);
    return result.ok ? { models: result.value } : { error: result.error };
  }
  const key = text(input?.apiKey)?.trim() || (await getAiSettings()).gemini.apiKey;
  if (!key) return { error: "notConfigured" };
  const result = await listModels(key);
  return result.ok ? { models: result.value } : { error: result.error };
}

export type TestConnectionInput =
  | { provider: "gemini"; apiKey?: string; model: string | null }
  | { provider: "local"; baseUrl?: string; apiKey?: string; model: string | null }
  | { provider: "opencode"; apiKey?: string; model: string | null }
  | { provider: "cloudflare"; accountId?: string; apiKey?: string; model: string | null };

const TEST_PROMPT = { system: "Answer with the JSON asked for.", user: 'Reply with {"ok": true}.' };
const TEST_SCHEMA: AiSchema = { type: "OBJECT", properties: { ok: { type: "BOOLEAN" } }, required: ["ok"] };

/**
 * Proves the typed (or saved) settings work. Gemini and the cloud presets: one tiny request.
 * Local server: the model list, then — when a model is chosen — one tiny request to it as well.
 */
export async function testAiConnectionAction(input: TestConnectionInput): Promise<{ ok: true; model: string | null; modelCount?: number } | Failure> {
  const denied = await adminOnly();
  if (denied) return denied;
  if (input?.provider === "local") {
    const connection = await localConnection(input);
    if ("error" in connection) return connection;
    const models = await listLocalModels(connection);
    if (!models.ok) return { error: models.error };
    const model = text(input.model)?.trim();
    if (!model) return { ok: true, model: null, modelCount: models.value.length };
    const result = await generateJson<{ ok: boolean }>(TEST_PROMPT, TEST_SCHEMA, { provider: "local", ...connection, model }, { timeoutMs: LOCAL_TEST_TIMEOUT_MS });
    return result.ok ? { ok: true, model } : { error: result.error };
  }

  if (input?.provider === "opencode") {
    const saved = (await getAiSettings()).opencode;
    const apiKey = text(input.apiKey)?.trim() || saved.apiKey;
    if (!apiKey) return { error: "notConfigured" };
    const model = text(input.model)?.trim() || saved.model || OPENCODE_GO_DEFAULT_MODEL;
    const result = await generateJson<{ ok: boolean }>(TEST_PROMPT, TEST_SCHEMA, { provider: "opencode", apiKey, model });
    return result.ok ? { ok: true, model: result.model ?? model } : { error: result.error };
  }

  if (input?.provider === "cloudflare") {
    const saved = (await getAiSettings()).cloudflare;
    const accountId = text(input.accountId)?.trim() || saved.accountId;
    const apiKey = text(input.apiKey)?.trim() || saved.apiKey;
    if (!accountId || !apiKey) return { error: "notConfigured" };
    if (!isCloudflareAccountId(accountId)) return { error: "badAccountId" };
    const model = cloudflareModel(text(input.model) || saved.model);
    const result = await generateJson<{ ok: boolean }>(TEST_PROMPT, TEST_SCHEMA, { provider: "cloudflare", accountId, apiKey, model });
    return result.ok ? { ok: true, model } : { error: result.error };
  }

  const apiKey = text(input?.apiKey)?.trim() || (await getAiSettings()).gemini.apiKey;
  if (!apiKey) return { error: "notConfigured" };
  const result = await generateJson<{ ok: boolean }>(TEST_PROMPT, TEST_SCHEMA, { provider: "gemini", apiKey, model: text(input?.model) });
  return result.ok ? { ok: true, model: result.model ?? null } : { error: result.error };
}

export async function suggestCategoriesAction(ids: number[]): Promise<{ suggestions: Record<number, number> } | Failure> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  if (!(await isAiFeatureOn("categories"))) return { error: "featureDisabled" };
  // Stored picks come back as they are; only the rest is asked, and its answers stored.
  const result = await aiPicksFor(ids.filter((id) => Number.isInteger(id)), suggestCategories);
  return result.ok ? { suggestions: result.value } : { error: result.error };
}

export async function summarizePeriodAction(key: string, facts: SummaryFacts): Promise<{ summary: PeriodSummary } | Failure> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  if (!(await isAiFeatureOn("summary"))) return { error: "featureDisabled" };
  const result = await summarizePeriod(key, facts, await getLocale());
  return result.ok ? { summary: result.value } : { error: result.error };
}

/** Returns the exact anonymized JSON payload preview + local metadata without sending anything to AI. */
export async function getMonthlyReviewPreviewAction(month: string): Promise<{ preview: MonthlyReviewPreview } | Failure> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  if (!MONTH_RE.test(month)) return { error: "badResponse" };
  const preview = await loadMonthlyReviewPreview(month, await getLocale());
  return { preview };
}

/** Sends the anonymized aggregate payload for `month` to the configured AI provider and caches the answer. */
export async function generateMonthlyReviewAction(
  month: string,
): Promise<{ review: MonthlyReviewView; preview: MonthlyReviewPreview } | Failure> {
  if (!(await getCurrentUser())) return { error: "signedOut" };
  if (!MONTH_RE.test(month)) return { error: "badResponse" };
  const settings = await getAiSettings();
  if (!settings.enabled || !isProviderConfigured(settings)) return { error: "notConfigured" };
  if (!(await isAiFeatureOn("monthlyReview", settings))) return { error: "featureDisabled" };
  const result = await generateMonthlyReview(month, await getLocale());
  return result.ok ? result.value : { error: result.error };
}
