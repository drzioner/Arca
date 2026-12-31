import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";
import { generateGeminiJson } from "@/lib/gemini";
import { generateOpenCodeSessionId, generateLocalJson, isOpenCodeUrl, normalizeBaseUrl, type LocalAiConfig } from "@/lib/openai-compatible";
import {
  AI_FEATURE_KEYS,
  AI_FEATURE_META,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_DEFAULT_MODEL,
  OPENCODE_GO_ZDR_MODEL_IDS,
  aiFeatureSettingKey,
  cloudflareBaseUrl,
  cloudflareModel,
  isCloudflareAccountId,
  isRemoteHostUrl,
  isRemoteProvider,
  resolveAiFeatureEnabled,
  type AiFeatureKey,
  type AiProvider,
  type AiSettingsView,
  type SaveAiSettingsInput,
} from "@/lib/ai-shared";
import type { Checked } from "@/lib/ai-figures";
import type { AiResult, AiSchema } from "@/lib/ai-schema";

export type { AiError, AiResult, AiSchema } from "@/lib/ai-schema";

// The one seam every AI feature goes through. Settings › AI picks ONE provider for the
// whole app: Google Gemini (lib/gemini.ts), a local server that speaks the OpenAI API
// (lib/openai-compatible.ts), or OpenCode Go and Cloudflare Workers AI (remote cloud
// presets over the same OpenAI-compatible client). Server only: keys and the OpenCode session id live in
// app_settings and never reach the browser — Settings › AI only learns whether a key is
// saved (toAiSettingsView).
//
// Receipt scanning always uses the local server's vision model, whichever provider writes
// the text: photos never go to a cloud provider.

const KEYS = {
  enabled: "ai_enabled",
  provider: "ai_provider",
  geminiKey: "ai_gemini_key",
  geminiModel: "ai_model",
  localBaseUrl: "ai_local_base_url",
  localModel: "ai_local_model",
  localVisionModel: "ai_local_vision_model",
  localKey: "ai_local_api_key",
  opencodeKey: "ai_opencode_api_key",
  opencodeModel: "ai_opencode_model",
  opencodeSessionId: "ai_opencode_session_id",
  cloudflareAccountId: "ai_cloudflare_account_id",
  cloudflareKey: "ai_cloudflare_api_token",
  cloudflareModel: "ai_cloudflare_model",
} as const;

const ALL_KEYS = [...Object.values(KEYS), ...AI_FEATURE_KEYS.map(aiFeatureSettingKey)];

export interface LocalAiSettings {
  baseUrl: string | null;
  model: string | null;
  visionModel: string | null;
  apiKey: string | null;
}

export interface OpenCodeAiSettings {
  apiKey: string | null;
  model: string;
  sessionId: string | null;
}

export interface CloudflareAiSettings {
  accountId: string | null;
  apiKey: string | null;
  model: string;
}

export interface AiSettings {
  provider: AiProvider;
  enabled: boolean;
  gemini: { apiKey: string | null; model: string | null };
  local: LocalAiSettings;
  opencode: OpenCodeAiSettings;
  cloudflare: CloudflareAiSettings;
  /** Stored per-feature switch values (`true` = "1", `false` = "0", `null` = unset/default). */
  featureOverrides: Record<AiFeatureKey, boolean | null>;
}

/**
 * Receipt scanning used to be set with OLLAMA_HOST / OLLAMA_VISION_MODEL. Those still fill
 * the address and the vision model while nothing was saved for them, so an existing setup
 * keeps scanning. A saved empty value means "cleared on purpose" and wins over the env.
 */
function envDefaults(): { baseUrl: string | null; visionModel: string | null } {
  const host = process.env.OLLAMA_HOST?.trim();
  const baseUrl = host ? normalizeBaseUrl(host) : null;
  const visionModel = process.env.OLLAMA_VISION_MODEL?.trim() || (baseUrl ? "llava" : null);
  return { baseUrl, visionModel };
}

function parseProvider(raw: string | null): AiProvider {
  if (raw === "local") return "local";
  if (raw === "opencode") return "opencode";
  if (raw === "cloudflare") return "cloudflare";
  return "gemini";
}

function parseBoolOverride(raw: string | undefined): boolean | null {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return null;
}

/** True when the chosen provider sends data off this server. */
export function isRemoteAiSettings(settings: Pick<AiSettings, "provider" | "local">): boolean {
  if (isRemoteProvider(settings.provider)) return true;
  return isRemoteHostUrl(settings.local.baseUrl);
}

/** Resolves effective on/off flags for every AI feature under `settings`. */
export function effectiveFeatures(settings: Pick<AiSettings, "provider" | "local" | "featureOverrides">): Record<AiFeatureKey, boolean> {
  const remote = isRemoteAiSettings(settings);
  const out = {} as Record<AiFeatureKey, boolean>;
  for (const key of AI_FEATURE_KEYS) {
    const override = settings.featureOverrides[key];
    const stored = override === true ? "1" : override === false ? "0" : null;
    out[key] = resolveAiFeatureEnabled(key, stored, remote);
  }
  return out;
}

export async function getAiSettings(): Promise<AiSettings> {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, ALL_KEYS));
  const stored = (key: string) => rows.find((r) => r.key === key)?.value;
  const value = (key: string) => stored(key) || null;
  // Saved (even empty) beats the env default; a missing row falls back to it.
  const orEnv = (key: string, fallback: string | null) => (stored(key) !== undefined ? value(key) : fallback);
  const env = envDefaults();
  const featureOverrides = {} as Record<AiFeatureKey, boolean | null>;
  for (const key of AI_FEATURE_KEYS) {
    featureOverrides[key] = parseBoolOverride(stored(aiFeatureSettingKey(key)) ?? undefined);
  }
  return {
    provider: parseProvider(value(KEYS.provider)),
    enabled: value(KEYS.enabled) === "1",
    gemini: { apiKey: value(KEYS.geminiKey), model: value(KEYS.geminiModel) },
    local: {
      baseUrl: orEnv(KEYS.localBaseUrl, env.baseUrl),
      model: value(KEYS.localModel),
      visionModel: orEnv(KEYS.localVisionModel, env.visionModel),
      apiKey: value(KEYS.localKey),
    },
    opencode: {
      apiKey: value(KEYS.opencodeKey),
      model: value(KEYS.opencodeModel) ?? OPENCODE_GO_DEFAULT_MODEL,
      sessionId: value(KEYS.opencodeSessionId),
    },
    cloudflare: {
      accountId: value(KEYS.cloudflareAccountId),
      apiKey: value(KEYS.cloudflareKey),
      model: cloudflareModel(value(KEYS.cloudflareModel)),
    },
    featureOverrides,
  };
}

/** The provider has what it needs to answer: Gemini a key, OpenCode Go a key and model,
 *  Cloudflare an account ID and token, the local server an address and a model. */
export function isProviderConfigured(settings: Pick<AiSettings, "provider" | "gemini" | "local" | "opencode" | "cloudflare">): boolean {
  if (settings.provider === "cloudflare") return !!settings.cloudflare.accountId && !!settings.cloudflare.apiKey;
  if (settings.provider === "local") return !!settings.local.baseUrl && !!settings.local.model;
  if (settings.provider === "opencode") return !!settings.opencode.apiKey && !!settings.opencode.model;
  return !!settings.gemini.apiKey;
}

export function toAiSettingsView(settings: AiSettings): AiSettingsView {
  const hint = (key: string | null) => (key ? key.slice(-4) : null);
  return {
    provider: settings.provider,
    enabled: settings.enabled,
    gemini: { hasKey: !!settings.gemini.apiKey, keyHint: hint(settings.gemini.apiKey), model: settings.gemini.model },
    local: {
      baseUrl: settings.local.baseUrl,
      model: settings.local.model,
      visionModel: settings.local.visionModel,
      hasKey: !!settings.local.apiKey,
      keyHint: hint(settings.local.apiKey),
    },
    opencode: {
      hasKey: !!settings.opencode.apiKey,
      keyHint: hint(settings.opencode.apiKey),
      model: settings.opencode.model,
    },
    cloudflare: {
      hasKey: !!settings.cloudflare.apiKey,
      keyHint: hint(settings.cloudflare.apiKey),
      accountId: settings.cloudflare.accountId,
      model: settings.cloudflare.model,
    },
    featureOverrides: { ...settings.featureOverrides },
    features: effectiveFeatures(settings),
    isRemote: isRemoteAiSettings(settings),
  };
}

/** AI features show only when switched on and the chosen provider is set up. */
export async function isAiReady(): Promise<boolean> {
  const settings = await getAiSettings();
  return settings.enabled && isProviderConfigured(settings);
}

/** True only when AI is on, configured, and this specific feature switch is enabled. */
export async function isAiFeatureOn(key: AiFeatureKey, settings?: AiSettings): Promise<boolean> {
  const s = settings ?? (await getAiSettings());
  if (!s.enabled || !isProviderConfigured(s)) return false;
  return effectiveFeatures(s)[key];
}

/** Returns the stable per-install `x-opencode-session` id, creating one on first use. */
export async function getOrCreateOpenCodeSessionId(): Promise<string> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEYS.opencodeSessionId)).limit(1);
  if (row?.value?.trim()) return row.value.trim();
  const created = generateOpenCodeSessionId();
  await db
    .insert(appSettings)
    .values({ key: KEYS.opencodeSessionId, value: created })
    .onConflictDoNothing({ target: appSettings.key });
  const [saved] = await db.select().from(appSettings).where(eq(appSettings.key, KEYS.opencodeSessionId)).limit(1);
  return saved?.value?.trim() || created;
}

/**
 * Where receipt photos go: the local server with its vision model, or null when there is
 * none. A remote address saved under the local settings is refused too, so receipt images
 * never leave this server or the LAN.
 */
export async function getReceiptScanConfig(): Promise<LocalAiConfig | null> {
  const { local } = await getAiSettings();
  if (!local.baseUrl || !local.visionModel || isRemoteHostUrl(local.baseUrl)) return null;
  return { baseUrl: local.baseUrl, model: local.visionModel, apiKey: local.apiKey };
}

/** Local text model on the user's own server (never remote/cloud) for optional receipt cleanup. */
export async function getLocalTextConfig(): Promise<LocalAiConfig | null> {
  const { local } = await getAiSettings();
  if (!local.baseUrl || !local.model || isRemoteHostUrl(local.baseUrl)) return null;
  return { baseUrl: local.baseUrl, model: local.model, apiKey: local.apiKey };
}

export async function isReceiptScanReady(): Promise<boolean> {
  return (await getReceiptScanConfig()) !== null;
}

async function setSetting(key: string, value: string | null) {
  if (value == null) {
    await db.delete(appSettings).where(eq(appSettings.key, key));
    return;
  }
  await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

/**
 * Saves Settings › AI. The address is stored normalised (no trailing slash); one that
 * isn't an http(s) address is refused. AI only stays switched on when the chosen
 * provider is set up.
 */
export async function saveAiSettings(input: SaveAiSettingsInput): Promise<{ ok: true } | { ok: false; error: "badAddress" | "badAccountId" }> {
  const typedUrl = input.local.baseUrl?.trim() ?? "";
  const baseUrl = typedUrl ? normalizeBaseUrl(typedUrl) : null;
  if (typedUrl && !baseUrl) return { ok: false, error: "badAddress" };
  const accountId = input.cloudflare?.accountId?.trim();
  if (accountId && !isCloudflareAccountId(accountId)) return { ok: false, error: "badAccountId" };

  const previous = await getAiSettings();
  const wasRemote = isRemoteAiSettings(previous);
  const provider: AiProvider = parseProvider(input.provider);
  const nextRemote = isRemoteProvider(provider) || (provider === "local" && isRemoteHostUrl(baseUrl));
  const localToRemote = !wasRemote && nextRemote;
  // Consent given to another cloud provider doesn't carry over to Cloudflare.
  const toCloudflare = provider === "cloudflare" && previous.provider !== "cloudflare";

  await setSetting(KEYS.provider, provider);
  if (input.gemini.apiKey !== undefined) await setSetting(KEYS.geminiKey, input.gemini.apiKey?.trim() || null);
  await setSetting(KEYS.geminiModel, input.gemini.model?.trim() || null);
  // Empty is saved as "" (not deleted) so the OLLAMA_* env defaults don't come back.
  await setSetting(KEYS.localBaseUrl, baseUrl ?? "");
  await setSetting(KEYS.localModel, input.local.model?.trim() || null);
  await setSetting(KEYS.localVisionModel, input.local.visionModel?.trim() ?? "");
  if (input.local.apiKey !== undefined) await setSetting(KEYS.localKey, input.local.apiKey?.trim() || null);

  if (input.opencode) {
    if (input.opencode.apiKey !== undefined) await setSetting(KEYS.opencodeKey, input.opencode.apiKey?.trim() || null);
    if (input.opencode.model !== undefined) {
      await setSetting(KEYS.opencodeModel, input.opencode.model?.trim() || OPENCODE_GO_DEFAULT_MODEL);
    }
  }

  if (input.cloudflare) {
    const { apiKey, model } = input.cloudflare;
    if (input.cloudflare.accountId !== undefined) await setSetting(KEYS.cloudflareAccountId, accountId || null);
    if (apiKey !== undefined) await setSetting(KEYS.cloudflareKey, apiKey?.trim() || null);
    if (model !== undefined) await setSetting(KEYS.cloudflareModel, cloudflareModel(model));
  }

  for (const key of AI_FEATURE_KEYS) {
    if ((localToRemote || toCloudflare) && AI_FEATURE_META[key].sendsMerchantNames) {
      // Clear overrides so features sending merchant names revert to OFF until re-enabled on the remote provider.
      await setSetting(aiFeatureSettingKey(key), null);
      continue;
    }
    if (!input.features || !(key in input.features)) continue;
    const val = input.features[key];
    if (val === undefined) continue;
    await setSetting(aiFeatureSettingKey(key), val === null ? null : val ? "1" : "0");
  }

  const saved = await getAiSettings();
  await setSetting(KEYS.enabled, input.enabled && isProviderConfigured(saved) ? "1" : "0");
  return { ok: true };
}

/** Settings to try before they are saved (Settings › AI's "Test connection"). */
export type AiOverride =
  | { provider: "gemini"; apiKey: string; model: string | null }
  | { provider: "local"; baseUrl: string; model: string; apiKey: string | null }
  | { provider: "opencode"; apiKey: string; model: string }
  | { provider: "cloudflare"; accountId: string; apiKey: string; model: string };

/**
 * A local reasoning model thinks out loud by default, which turns a one-line JSON
 * answer into a minute-long monologue. Only the user's own server gets asked not to
 * think: a remote address keeps whatever the provider does.
 */
function localReasoningEffort(baseUrl: string): "none" | undefined {
  return isRemoteHostUrl(baseUrl) ? undefined : "none";
}

function generateCloudflareJson<T>(
  { accountId, apiKey, model }: { accountId: string; apiKey: string; model: string },
  prompt: { system: string; user: string },
  schema: AiSchema,
) {
  return generateLocalJson<T>({ baseUrl: cloudflareBaseUrl(accountId), model, apiKey }, prompt, schema);
}

/**
 * One request that must answer with JSON matching `schema` (written in Gemini's OpenAPI
 * subset; the OpenAI-compatible client converts and validates it). Uses the saved
 * provider and settings unless `override` is given. Returns a typed error instead of
 * throwing, so each feature can say what went wrong in its own words.
 */
export async function generateJson<T>(
  prompt: { system: string; user: string },
  schema: AiSchema,
  override?: AiOverride,
  options?: { timeoutMs?: number },
): Promise<AiResult<T> & { model?: string }> {
  if (override?.provider === "gemini") return generateGeminiJson<T>(prompt, schema, { apiKey: override.apiKey, model: override.model });
  if (override?.provider === "local") {
    const normalized = normalizeBaseUrl(override.baseUrl) ?? override.baseUrl;
    const sessionId = isOpenCodeUrl(normalized) ? await getOrCreateOpenCodeSessionId() : null;
    return generateLocalJson<T>({ ...override, baseUrl: normalized, opencodeSessionId: sessionId }, prompt, schema, {
      timeoutMs: options?.timeoutMs,
      reasoningEffort: localReasoningEffort(normalized),
    });
  }
  if (override?.provider === "opencode") {
    const sessionId = await getOrCreateOpenCodeSessionId();
    return generateLocalJson<T>(
      { baseUrl: OPENCODE_GO_BASE_URL, model: override.model, apiKey: override.apiKey, opencodeSessionId: sessionId },
      prompt,
      schema,
    );
  }

  if (override?.provider === "cloudflare") return generateCloudflareJson<T>(override, prompt, schema);

  const settings = await getAiSettings();
  if (!settings.enabled || !isProviderConfigured(settings)) return { ok: false, error: "notConfigured" };
  if (settings.provider === "cloudflare") {
    const { accountId, apiKey, model } = settings.cloudflare;
    return generateCloudflareJson<T>({ accountId: accountId!, apiKey: apiKey!, model }, prompt, schema);
  }
  if (settings.provider === "local") {
    const { baseUrl, model, apiKey } = settings.local;
    const normalized = normalizeBaseUrl(baseUrl!) ?? baseUrl!;
    const sessionId = isOpenCodeUrl(normalized) ? await getOrCreateOpenCodeSessionId() : null;
    return generateLocalJson<T>({ baseUrl: normalized, model: model!, apiKey, opencodeSessionId: sessionId }, prompt, schema, {
      timeoutMs: options?.timeoutMs,
      reasoningEffort: localReasoningEffort(normalized),
    });
  }
  if (settings.provider === "opencode") {
    const sessionId = await getOrCreateOpenCodeSessionId();
    return generateLocalJson<T>(
      {
        baseUrl: OPENCODE_GO_BASE_URL,
        model: settings.opencode.model,
        apiKey: settings.opencode.apiKey,
        opencodeSessionId: sessionId,
      },
      prompt,
      schema,
    );
  }
  return generateGeminiJson<T>(prompt, schema, { apiKey: settings.gemini.apiKey!, model: settings.gemini.model });
}

const RETRY_WINDOW_MS = 45_000;

/**
 * generateJson for text a person will read: `check` returns the answer fit to show, or
 * what is wrong with it. A wrong answer is asked for once more, naming the problem.
 */
export async function generateCheckedJson<T>(
  prompt: { system: string; user: string },
  schema: AiSchema,
  check: (answer: unknown) => Checked<T>,
): Promise<AiResult<T> & { model?: string }> {
  let user = prompt.user;
  const started = Date.now();
  // A person is waiting: a slow rejected answer is not asked for again.
  for (let attempt = 0; attempt < 2 && (attempt === 0 || Date.now() - started < RETRY_WINDOW_MS); attempt++) {
    const result = await generateJson<unknown>({ system: prompt.system, user }, schema);
    if (!result.ok) return result;
    const checked = check(result.value);
    if (checked.ok) return { ok: true, value: checked.value, model: result.model };
    console.warn(`[ai] answer rejected: ${checked.problem}`);
    user = `${prompt.user}\n\nYour previous answer could not be used (${checked.problem}). Answer again.`;
  }
  return { ok: false, error: "badResponse" };
}

/** True when the saved service is one that keeps nothing: your own server, or an
 *  OpenCode Go model marked zero-retention. Asked before anything is sent unasked. */
export function keepsNothing(settings: Pick<AiSettings, "provider" | "local" | "opencode">): boolean {
  if (settings.provider === "local") return !isRemoteAiSettings(settings);
  return settings.provider === "opencode" && OPENCODE_GO_ZDR_MODEL_IDS.includes(settings.opencode.model);
}
