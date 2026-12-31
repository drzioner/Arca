// Constants shared by the AI features' server code (lib/ai-features.ts,
// lib/monthly-review-data.ts) and their client components — kept apart because the
// server modules reach the database.

/** At most this many transactions per category request: one call, well inside free-tier limits. */
export const AI_CATEGORY_BATCH = 30;

/** Which AI service answers, for the whole app. */
export type AiProvider = "gemini" | "local" | "opencode" | "cloudflare";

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

/** Workers AI models offered by the Cloudflare preset; the first one is the default. */
export const CLOUDFLARE_MODELS = [
  { id: "@cf/openai/gpt-oss-120b", noteKey: "gptOss" },
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", noteKey: "llama" },
] as const;

export const CLOUDFLARE_DEFAULT_MODEL: string = CLOUDFLARE_MODELS[0].id;

/** The given model when the preset offers it, else the default. */
export function cloudflareModel(model: string | null | undefined): string {
  return CLOUDFLARE_MODELS.find((m) => m.id === model?.trim())?.id ?? CLOUDFLARE_DEFAULT_MODEL;
}

/** A Cloudflare account ID: 32 hex characters. It goes into the URL, so nothing else passes. */
export function isCloudflareAccountId(value: string): boolean {
  return /^[0-9a-f]{32}$/i.test(value);
}

/** Workers AI's OpenAI-compatible base URL for one account (chat completions). */
export function cloudflareBaseUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
}

/** Every opt-in AI feature with its own `ai_feature_<key>` switch in app_settings. */
export const AI_FEATURE_KEYS = ["categories", "summary", "monthlyReview", "phoneAds", "receiptNames"] as const;
export type AiFeatureKey = (typeof AI_FEATURE_KEYS)[number];

/** Whether a feature sends merchant names (and therefore defaults to OFF on remote providers). */
export const AI_FEATURE_META: Record<AiFeatureKey, { sendsMerchantNames: boolean }> = {
  categories: { sendsMerchantNames: true },
  summary: { sendsMerchantNames: true },
  monthlyReview: { sendsMerchantNames: false },
  phoneAds: { sendsMerchantNames: true },
  receiptNames: { sendsMerchantNames: true },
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
  return provider === "gemini" || provider === "opencode" || provider === "cloudflare";
}

/** True when an IPv6 literal is loopback (::1), unique local (fc00::/7), or link-local (fe80::/10). */
function isLocalIpv6(rawHost: string): boolean {
  const stripped = rawHost.replace(/^\[|\]$/g, "");
  const zoneIdx = stripped.indexOf("%");
  const addr = zoneIdx >= 0 ? stripped.slice(0, zoneIdx) : stripped;
  const halves = addr.split("::");
  if (halves.length > 2) return false;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        // Dotted-quad tail (e.g. ::ffff:192.0.2.1): only in last position.
        if (i !== tokens.length - 1) return null;
        const octets = tok.split(".").map((n) => (/^\d{1,3}$/.test(n) ? Number(n) : -1));
        if (octets.length !== 4 || octets.some((n) => n < 0 || n > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return false;
  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return false;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== 8) return false;
    groups = left;
  }
  // ::1 loopback
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;
  // fc00::/7 unique local address (fc00..fdff)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local address (fe80..febf)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  return false;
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
  // IPv6 literals must be checked before the `!host.includes(".")` LAN-hostname rule.
  if (host.startsWith("[") || host.includes(":")) {
    return !isLocalIpv6(host);
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") return false;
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
  cloudflare: { hasKey: boolean; keyHint: string | null; accountId: string | null; model: string };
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
  cloudflare?: { apiKey?: string | null; accountId?: string | null; model?: string | null };
  features?: Partial<Record<AiFeatureKey, boolean | null>>;
}
