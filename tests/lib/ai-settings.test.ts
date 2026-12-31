import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import {
  effectiveFeatures,
  generateJson,
  getAiSettings,
  getOrCreateOpenCodeSessionId,
  getReceiptScanConfig,
  isAiFeatureOn,
  isAiReady,
  isReceiptScanReady,
  isRemoteAiSettings,
  saveAiSettings,
  toAiSettingsView,
} from "@/lib/ai-provider";
import { CLOUDFLARE_DEFAULT_MODEL, OPENCODE_GO_DEFAULT_MODEL, isRemoteHostUrl, type SaveAiSettingsInput } from "@/lib/ai-shared";
import type { AiSchema } from "@/lib/ai-schema";

beforeAll(migrateTestDb);
afterAll(removeTestDb);
beforeEach(clearFixtures);
afterEach(() => vi.unstubAllEnvs());

const blank: SaveAiSettingsInput = {
  provider: "gemini",
  enabled: false,
  gemini: { model: null },
  local: { baseUrl: null, model: null, visionModel: null },
};

describe("AI settings", () => {
  it("defaults to Gemini, switched off", async () => {
    vi.stubEnv("OLLAMA_HOST", "");
    const settings = await getAiSettings();
    expect(settings.provider).toBe("gemini");
    expect(settings.enabled).toBe(false);
    expect(await isAiReady()).toBe(false);
  });

  it("round-trips the local provider and never shows its key", async () => {
    const saved = await saveAiSettings({
      provider: "local",
      enabled: true,
      gemini: { apiKey: "AIza-gemini-1234", model: null },
      local: { baseUrl: " http://192.168.2.10:11434/ ", model: "llama3.1:8b", visionModel: "llava", apiKey: "sk-local-9876" },
    });
    expect(saved).toEqual({ ok: true });

    const settings = await getAiSettings();
    expect(settings.provider).toBe("local");
    expect(settings.enabled).toBe(true);
    expect(settings.local).toEqual({ baseUrl: "http://192.168.2.10:11434", model: "llama3.1:8b", visionModel: "llava", apiKey: "sk-local-9876" });
    expect(await isAiReady()).toBe(true);

    const view = toAiSettingsView(settings);
    expect(view.local).toEqual({ baseUrl: "http://192.168.2.10:11434", model: "llama3.1:8b", visionModel: "llava", hasKey: true, keyHint: "9876" });
    expect(view.gemini).toEqual({ hasKey: true, keyHint: "1234", model: null });
    expect(JSON.stringify(view)).not.toContain("sk-local");
    expect(JSON.stringify(view)).not.toContain("AIza");
  });

  it("keeps a saved key when none is typed and removes it on null", async () => {
    await saveAiSettings({ ...blank, local: { ...blank.local, apiKey: "sk-keep" } });
    await saveAiSettings(blank);
    expect((await getAiSettings()).local.apiKey).toBe("sk-keep");
    await saveAiSettings({ ...blank, local: { ...blank.local, apiKey: null } });
    expect((await getAiSettings()).local.apiKey).toBeNull();
  });

  it("refuses an address that isn't http(s)", async () => {
    expect(await saveAiSettings({ ...blank, provider: "local", local: { ...blank.local, baseUrl: "ftp://nas" } })).toEqual({ ok: false, error: "badAddress" });
  });

  it("only stays switched on when the chosen provider is set up", async () => {
    await saveAiSettings({ ...blank, provider: "local", enabled: true, local: { ...blank.local, baseUrl: "http://host:11434" } });
    expect((await getAiSettings()).enabled).toBe(false);

    await saveAiSettings({ ...blank, provider: "gemini", enabled: true, gemini: { apiKey: "AIza-x", model: null } });
    expect(await isAiReady()).toBe(true);
    // Switching to an unconfigured local server turns AI off rather than breaking it.
    await saveAiSettings({ ...blank, provider: "local", enabled: true });
    expect(await isAiReady()).toBe(false);
  });

  it("offers receipt scanning only with a local vision model, whatever the provider", async () => {
    vi.stubEnv("OLLAMA_HOST", "");
    await saveAiSettings({ ...blank, provider: "gemini", local: { ...blank.local, baseUrl: "http://host:11434" } });
    expect(await isReceiptScanReady()).toBe(false);

    await saveAiSettings({ ...blank, provider: "gemini", local: { baseUrl: "http://host:11434", model: null, visionModel: "llava", apiKey: "k" } });
    expect(await getReceiptScanConfig()).toEqual({ baseUrl: "http://host:11434", model: "llava", apiKey: "k" });
  });

  it("falls back to OLLAMA_HOST / OLLAMA_VISION_MODEL until the fields are saved", async () => {
    vi.stubEnv("OLLAMA_HOST", "http://ollama:11434/");
    vi.stubEnv("OLLAMA_VISION_MODEL", "llava:13b");
    expect((await getAiSettings()).local).toMatchObject({ baseUrl: "http://ollama:11434", visionModel: "llava:13b" });
    expect(await isReceiptScanReady()).toBe(true);

    // Cleared on purpose in Settings › AI: the env no longer fills them.
    await saveAiSettings(blank);
    expect((await getAiSettings()).local).toMatchObject({ baseUrl: null, visionModel: null });
    expect(await isReceiptScanReady()).toBe(false);
  });

  it("saves OpenCode Go settings with ZDR default model and never leaks the key or session id", async () => {
    await saveAiSettings({
      ...blank,
      provider: "opencode",
      enabled: true,
      opencode: { apiKey: "sk-oc-secret-4321" },
    });
    const settings = await getAiSettings();
    expect(settings.provider).toBe("opencode");
    expect(settings.enabled).toBe(true);
    expect(settings.opencode.model).toBe(OPENCODE_GO_DEFAULT_MODEL);
    expect(isRemoteAiSettings(settings)).toBe(true);
    expect(await isAiReady()).toBe(true);

    const session1 = await getOrCreateOpenCodeSessionId();
    const session2 = await getOrCreateOpenCodeSessionId();
    expect(session1).toMatch(/^ses_arca_[0-9a-f]{24}$/);
    expect(session2).toBe(session1);

    const view = toAiSettingsView(await getAiSettings());
    expect(view.opencode).toEqual({ hasKey: true, keyHint: "4321", model: OPENCODE_GO_DEFAULT_MODEL });
    expect(view.isRemote).toBe(true);
    expect(JSON.stringify(view)).not.toContain("sk-oc-secret");
    expect(JSON.stringify(view)).not.toContain(session1);
  });

  it("turns merchant-sending features OFF by default on remote providers and ON on local", async () => {
    // Local server: all three features default ON when AI is enabled.
    await saveAiSettings({
      ...blank,
      provider: "local",
      enabled: true,
      local: { baseUrl: "http://192.168.1.20:11434", model: "llama3.1:8b", visionModel: null },
    });
    expect(await isAiFeatureOn("categories")).toBe(true);
    expect(await isAiFeatureOn("summary")).toBe(true);
    expect(await isAiFeatureOn("monthlyReview")).toBe(true);
    expect(await isAiFeatureOn("receiptNames")).toBe(true);

    // OpenCode Go (remote): merchant-sending features default OFF; aggregate review stays ON.
    await saveAiSettings({
      ...blank,
      provider: "opencode",
      enabled: true,
      opencode: { apiKey: "sk-oc-9999", model: "hy4-flash" },
    });
    expect(await isAiFeatureOn("categories")).toBe(false);
    expect(await isAiFeatureOn("summary")).toBe(false);
    expect(await isAiFeatureOn("monthlyReview")).toBe(true);
    expect(await isAiFeatureOn("receiptNames")).toBe(false);

    // Gemini (remote): same safe defaults.
    await saveAiSettings({
      ...blank,
      provider: "gemini",
      enabled: true,
      gemini: { apiKey: "AIza-test", model: null },
    });
    expect(await isAiFeatureOn("categories")).toBe(false);
    expect(await isAiFeatureOn("summary")).toBe(false);
    expect(await isAiFeatureOn("monthlyReview")).toBe(true);
    expect(await isAiFeatureOn("receiptNames")).toBe(false);

    // Explicit per-feature overrides are honored.
    await saveAiSettings({
      ...blank,
      provider: "opencode",
      enabled: true,
      opencode: { apiKey: "sk-oc-9999", model: "hy4-flash" },
      features: { categories: true, monthlyReview: false },
    });
    expect(await isAiFeatureOn("categories")).toBe(true);
    expect(await isAiFeatureOn("summary")).toBe(false);
    expect(await isAiFeatureOn("monthlyReview")).toBe(false);

    // Local URL pointing at a public host counts as remote too (including public IPv6 literals).
    expect(isRemoteHostUrl("http://localhost:11434")).toBe(false);
    expect(isRemoteHostUrl("http://192.168.1.10:11434")).toBe(false);
    expect(isRemoteHostUrl("http://100.64.0.1:11434")).toBe(false);
    expect(isRemoteHostUrl("http://[::1]:11434")).toBe(false);
    expect(isRemoteHostUrl("http://[fc00::1]:11434")).toBe(false);
    expect(isRemoteHostUrl("http://[fd12:3456::1]:11434")).toBe(false);
    expect(isRemoteHostUrl("http://[fe80::1]:11434")).toBe(false);
    expect(isRemoteHostUrl("http://[2001:db8::1]:11434")).toBe(true);
    expect(isRemoteHostUrl("https://[2606:4700:4700::1111]/v1")).toBe(true);
    expect(isRemoteHostUrl("https://opencode.ai/zen/go/v1")).toBe(true);
    expect(
      effectiveFeatures({
        provider: "local",
        local: { baseUrl: "https://opencode.ai/zen/go/v1", model: "hy4-flash", visionModel: null, apiKey: null },
        featureOverrides: { categories: null, summary: null, monthlyReview: null, phoneAds: null, receiptNames: null },
      }),
    ).toEqual({ categories: false, summary: false, monthlyReview: true, phoneAds: false, receiptNames: false });
  });

  it("resets merchant-sending feature overrides when switching from local to a remote provider", async () => {
    await saveAiSettings({
      ...blank,
      provider: "local",
      enabled: true,
      local: { baseUrl: "http://192.168.1.10:11434", model: "llama3.1:8b", visionModel: null },
      features: { categories: true, summary: true, monthlyReview: false },
    });
    expect(await isAiFeatureOn("categories")).toBe(true);
    expect(await isAiFeatureOn("summary")).toBe(true);
    expect(await isAiFeatureOn("monthlyReview")).toBe(false);

    // Switching local -> OpenCode Go clears categories/summary even if the form still carries true.
    await saveAiSettings({
      ...blank,
      provider: "opencode",
      enabled: true,
      local: { baseUrl: "http://192.168.1.10:11434", model: "llama3.1:8b", visionModel: null },
      opencode: { apiKey: "sk-oc-transition", model: "hy4-flash" },
      features: { categories: true, summary: true, monthlyReview: false },
    });
    const afterRemote = await getAiSettings();
    expect(afterRemote.featureOverrides).toEqual({ categories: null, summary: null, monthlyReview: false, phoneAds: null, receiptNames: null });
    expect(await isAiFeatureOn("categories")).toBe(false);
    expect(await isAiFeatureOn("summary")).toBe(false);
    expect(await isAiFeatureOn("receiptNames")).toBe(false);
    expect(await isAiFeatureOn("monthlyReview")).toBe(false);

    // Re-enabling on the already-remote provider is honored.
    await saveAiSettings({
      ...blank,
      provider: "opencode",
      enabled: true,
      opencode: { model: "hy4-flash" },
      features: { categories: true, summary: true, monthlyReview: true },
    });
    expect(await isAiFeatureOn("categories")).toBe(true);
    expect(await isAiFeatureOn("summary")).toBe(true);
  });

  it("keeps receiptNames opt-in off on remote providers until explicitly enabled", async () => {
    await saveAiSettings({
      ...blank,
      provider: "local",
      enabled: true,
      local: { baseUrl: "http://192.168.1.10:11434", model: "qwen3.5:2b", visionModel: "glm-ocr" },
      features: { receiptNames: true },
    });
    expect(await isAiFeatureOn("receiptNames")).toBe(true);

    // Switching local -> Cloudflare clears the consent for sending product names.
    await saveAiSettings({
      ...blank,
      provider: "cloudflare",
      enabled: true,
      cloudflare: { accountId: "0123456789abcdef0123456789abcdef", apiKey: "invented-cf-token", model: CLOUDFLARE_DEFAULT_MODEL },
      features: { receiptNames: true },
    });
    expect((await getAiSettings()).featureOverrides.receiptNames).toBeNull();
    expect(await isAiFeatureOn("receiptNames")).toBe(false);

    // Explicit opt-in on the remote provider is honored.
    await saveAiSettings({
      ...blank,
      provider: "cloudflare",
      enabled: true,
      features: { receiptNames: true },
    });
    expect(await isAiFeatureOn("receiptNames")).toBe(true);
  });
});

describe("reasoning effort of the local provider", () => {
  const prompt = { system: "Answer.", user: "Reply." };
  const schema: AiSchema = { type: "OBJECT", properties: { ok: { type: "BOOLEAN" } }, required: ["ok"] };
  let calls: { body: Record<string, unknown> }[] = [];

  beforeEach(() => {
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: '{"ok": true}' } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks a local server not to think, and leaves the remote providers alone", async () => {
    // The user's own server: no thinking, so a short JSON answer comes back in seconds.
    await saveAiSettings({
      ...blank,
      provider: "local",
      enabled: true,
      local: { baseUrl: "http://192.168.2.10:11434", model: "qwen3.5:2b", visionModel: null },
    });
    await generateJson(prompt, schema);
    expect(calls[0].body.reasoning_effort).toBe("none");

    // A remote address saved as the local server keeps the provider's own defaults.
    await saveAiSettings({
      ...blank,
      provider: "local",
      enabled: true,
      local: { baseUrl: "https://example.com/v1", model: "gpt-like", visionModel: null },
    });
    await generateJson(prompt, schema);
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");

    // OpenCode Go: never asked not to think.
    await saveAiSettings({
      ...blank,
      provider: "opencode",
      enabled: true,
      opencode: { apiKey: "sk-oc-test", model: "hy4-flash" },
    });
    await generateJson(prompt, schema);
    expect(calls[2].body).not.toHaveProperty("reasoning_effort");

    // Cloudflare: never asked not to think.
    await saveAiSettings({
      ...blank,
      provider: "cloudflare",
      enabled: true,
      cloudflare: {
        accountId: "0123456789abcdef0123456789abcdef",
        apiKey: "invented-cf-token",
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      },
    });
    await generateJson(prompt, schema);
    expect(calls[3].body).not.toHaveProperty("reasoning_effort");
  });

  it("asks a typed local address not to think, but not a remote one", async () => {
    await generateJson(prompt, schema, { provider: "local", baseUrl: "http://192.168.2.10:11434", model: "qwen3.5:2b", apiKey: null });
    expect(calls[0].body.reasoning_effort).toBe("none");

    await generateJson(prompt, schema, { provider: "local", baseUrl: "https://example.com/v1", model: "gpt-like", apiKey: null });
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
  });

  it("asks a local server behind a Docker bridge not to think", async () => {
    await generateJson(prompt, schema, { provider: "local", baseUrl: "http://172.30.0.1:11435/v1", model: "qwen3.5:2b", apiKey: null });
    expect(calls[0].body.reasoning_effort).toBe("none");
  });
});
