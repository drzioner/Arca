// Constants shared by the AI features' server code (lib/ai-features.ts,
// lib/monthly-review-data.ts) and their client components — kept apart because the
// server modules reach the database.

/** At most this many transactions per category request: one call, well inside free-tier limits. */
export const AI_CATEGORY_BATCH = 30;

/** Which AI service answers, for the whole app. */
export type AiProvider = "gemini" | "local" | "opencode";

/** OpenCode Go's OpenAI-compatible endpoint (chat completions). */
export const OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";

/** Default OpenCode Go model: marked zdr=true with chat completions and structured output
 *  in norish/docs/ia.md (consulted 2026-12-12, line 22). */
export const OPENCODE_GO_DEFAULT_MODEL = "hy4-flash";

/** Only OpenCode Go models marked zero-data-retention (zdr=true) with chat completions
 *  and structured output in norish/docs/ia.md (lines 22-24). */
export const OPENCODE_GO_ZDR_MODELS = [
  { id: "hy4-flash", noteKey: "hy4" },
  { id: "glm-5.3-flash", noteKey: "glm" },
  { id: "deepseek-v4.1-flash", noteKey: "deepseek" },
] as const;

export const OPENCODE_GO_ZDR_MODEL_IDS: readonly string[] = OPENCODE_GO_ZDR_MODELS.map((m) => m.id);

/** Every opt-in AI feature with its own `ai_feature_<key>` switch in app_settings. */
export const AI_FEATURE_KEYS = ["categories", "summary", "monthlyReview"] as const;
export type AiFeatureKey = (typeof AI_FEATURE_KEYS)[number];

/** Whether a feature sends merchant names (and therefore defaults to OFF on remote providers). */
export const AI_FEATURE_META: Record<AiFeatureKey, { sendsMerchantNames: boolean }> = {
  categories: { sendsMerchantNames: true },
  summary: { sendsMerchantNames: true },
  monthlyReview: { sendsMerchantNames: false },
};

/** Stored app_settings key for one feature switch. */
export function aiFeatureSettingKey(key: AiFeatureKey): `ai_feature_${AiFeatureKey}` {
  return `ai_feature_${key}`;
}

/**
 * Effective on/off value for a single AI feature given its stored setting ("1" | "0" |
 * null) and whether the chosen provider is remote. Features that send merchant names
 * default to OFF when the provider is remote; everything else defaults to ON once AI is on.
 */
export function resolveAiFeatureEnabled(key: AiFeatureKey, storedValue: string | null | undefined, isRemote: boolean): boolean {
  if (storedValue === "1") return true;
  if (storedValue === "0") return false;
  if (isRemote && AI_FEATURE_META[key].sendsMerchantNames) return false;
  return true;
}

/** True when `provider` is a remote cloud service (data leaves the server). */
export function isRemoteProvider(provider: AiProvider): boolean {
  return provider === "gemini" || provider === "opencode";
}

/** True when an address points to a public/remote host rather than localhost or a LAN IP. */
export function isRemoteHostUrl(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return false;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0") return false;
  if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home.arpa") || host.endsWith(".internal")) return false;
  // Single-label Docker/LAN hostnames (e.g. "ollama", "dr-server").
  if (!host.includes(".")) return false;
  // RFC 1918 & Tailscale CGNAT ranges.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 127) return false;
  }
  return true;
}

/** What Settings › AI may see: never a key itself, only whether one is saved and its
 *  last four characters. */
export interface AiSettingsView {
  provider: AiProvider;
  enabled: boolean;
  gemini: { hasKey: boolean; keyHint: string | null; model: string | null };
  local: { baseUrl: string | null; model: string | null; visionModel: string | null; hasKey: boolean; keyHint: string | null };
  opencode: { hasKey: boolean; keyHint: string | null; model: string };
  /** Explicit saved overrides ("true" / "false" / null when following the provider default). */
  featureOverrides: Record<AiFeatureKey, boolean | null>;
  /** Effective state for each feature with the currently saved provider. */
  features: Record<AiFeatureKey, boolean>;
  /** True when the saved provider sends data off the server. */
  isRemote: boolean;
}

/** What Settings › AI saves. `apiKey`: a new key, null to remove it, undefined to keep the saved one. */
export interface SaveAiSettingsInput {
  provider: AiProvider;
  enabled: boolean;
  gemini: { apiKey?: string | null; model: string | null };
  local: { baseUrl: string | null; model: string | null; visionModel: string | null; apiKey?: string | null };
  opencode?: { apiKey?: string | null; model?: string | null };
  features?: Partial<Record<AiFeatureKey, boolean | null>>;
}
