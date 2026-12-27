import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";
import { generateJson, getAiSettings, isAiFeatureOn, isAiReady, saveAiSettings, toAiSettingsView } from "@/lib/ai-provider";
import { CLOUDFLARE_DEFAULT_MODEL, cloudflareBaseUrl, isCloudflareAccountId, type SaveAiSettingsInput } from "@/lib/ai-shared";
import type { AiSchema } from "@/lib/ai-schema";
import { generateLocalJson } from "@/lib/openai-compatible";

const accountId = "0123456789abcdef0123456789abcdef"; // invented
const token = "invented-cf-token-7788";
const llama = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const config = { baseUrl: cloudflareBaseUrl(accountId), model: CLOUDFLARE_DEFAULT_MODEL, apiKey: token };
const prompt = { system: "Answer.", user: "Reply." };
const schema: AiSchema = { type: "OBJECT", properties: { ok: { type: "BOOLEAN" } }, required: ["ok"] };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const answer = (message: Record<string, unknown>) => json({ choices: [{ message }] });

/** Fake fetch answering call by call (the last one repeats); returns the recorded calls. */
function fakeFetch(...responses: (() => Response)[]) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return responses[Math.min(calls.length - 1, responses.length - 1)]();
  }));
  return calls;
}

const blank: SaveAiSettingsInput = { provider: "gemini", enabled: false, gemini: { model: null }, local: { baseUrl: null, model: null, visionModel: null } };
const cloudflare: SaveAiSettingsInput = { ...blank, provider: "cloudflare", enabled: true, cloudflare: { accountId, apiKey: token } };

beforeAll(migrateTestDb);
afterAll(removeTestDb);
beforeEach(clearFixtures);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Cloudflare Workers AI settings", () => {
  it("accepts only 32 hex characters as account ID and saves nothing otherwise", async () => {
    expect(isCloudflareAccountId(accountId)).toBe(true);
    for (const bad of ["abc", `${accountId}a`, "g".repeat(32), "../".repeat(10) + "ab"]) {
      expect(await saveAiSettings({ ...cloudflare, cloudflare: { accountId: bad, apiKey: token } })).toEqual({ ok: false, error: "badAccountId" });
    }
    expect((await getAiSettings()).provider).toBe("gemini");
  });

  it("needs account ID and token, never shows the token, and keeps to the offered models", async () => {
    await saveAiSettings({ ...cloudflare, cloudflare: { accountId } });
    expect(await isAiReady()).toBe(false);

    await saveAiSettings({ ...cloudflare, cloudflare: { accountId, apiKey: token, model: "@cf/other/model" } });
    expect(await isAiReady()).toBe(true);
    const view = toAiSettingsView(await getAiSettings());
    expect(view.cloudflare).toEqual({ hasKey: true, keyHint: "7788", accountId, model: CLOUDFLARE_DEFAULT_MODEL });
    expect(view.isRemote).toBe(true);
    expect(JSON.stringify(view)).not.toContain(token);
  });

  it("starts merchant-sending features off, also coming from another cloud provider", async () => {
    await saveAiSettings({ ...blank, enabled: true, gemini: { apiKey: "invented", model: null } });
    await saveAiSettings({ ...blank, enabled: true, features: { categories: true, summary: true } });
    expect(await isAiFeatureOn("categories")).toBe(true);

    await saveAiSettings({ ...cloudflare, features: { categories: true, summary: true } });
    expect(await isAiFeatureOn("categories")).toBe(false);
    expect(await isAiFeatureOn("summary")).toBe(false);
    expect(await isAiFeatureOn("monthlyReview")).toBe(true);

    await saveAiSettings({ ...cloudflare, features: { categories: true } });
    expect(await isAiFeatureOn("categories")).toBe(true);
  });

  it("sends the saved settings to the account's endpoint with a Bearer token", async () => {
    await saveAiSettings({ ...cloudflare, cloudflare: { accountId, apiKey: token, model: llama } });
    const calls = fakeFetch(() => answer({ content: '{"ok": true}' }));
    expect(await generateJson(prompt, schema)).toEqual({ ok: true, value: { ok: true }, model: llama });
    expect(calls[0].url).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`);
    expect(calls[0].headers).toEqual({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
    expect(calls[0].body).toMatchObject({ model: llama, max_tokens: 4096 });
  });
});

describe("Cloudflare Workers AI answers", () => {
  it.each([
    ["plain content", { content: '{"ok": true}' }],
    ["content beside reasoning", { content: '{"ok": true}', reasoning_content: "thinking {nope}" }],
    ["content as parts", { content: [{ type: "text", text: '{"ok": true}' }] }],
    ["content as an object", { content: { ok: true } }],
    ["only reasoning", { content: null, reasoning_content: 'So the answer is {"ok": true}' }],
  ])("reads %s", async (_name, message) => {
    fakeFetch(() => answer(message));
    expect(await generateLocalJson(config, prompt, schema)).toMatchObject({ ok: true, value: { ok: true } });
  });

  it.each([
    [400, { error: { message: "response_format is not supported" } }],
    [422, { errors: [{ code: 5004, message: "Invalid data" }] }],
    [500, { errors: [{ message: "JSON Mode couldn't be met" }] }],
  ])("asks again without response_format after HTTP %i", async (status, body) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(() => json(body, status), () => answer({ content: '{"ok": true}' }));
    expect(await generateLocalJson(config, prompt, schema)).toMatchObject({ ok: true });
    expect(calls.map((c) => !!c.body.response_format)).toEqual([true, false]);
  });

  it("still validates the prompt-only answer and retries", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(() => json({}, 400), () => answer({ content: '{"ok": "yes"}' }));
    expect(await generateLocalJson(config, prompt, schema)).toEqual({ ok: false, error: "badResponse" });
    expect(calls.length).toBeGreaterThan(2);
  });

  it.each([
    [429, { errors: [{ code: 3036, message: "You have used up your daily free allocation of 10,000 neurons." }] }, "cloudflareDailyLimit"],
    [429, {}, "cloudflareDailyLimit"],
    [403, { error: { message: "daily free allocation of 10,000 neurons used" } }, "cloudflareDailyLimit"],
    [429, { errors: [{ code: 3040, message: "Capacity temporarily exceeded, please try again." }] }, "rateLimited"],
    [403, { errors: [{ code: 5035, message: "This model requires a Workers Paid plan." }] }, "modelUnavailable"],
    [401, { errors: [{ code: 10000, message: "Authentication error" }] }, "invalidKey"],
  ])("maps HTTP %i %j", async (status, body, error) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeFetch(() => json(body, status));
    expect(await generateLocalJson(config, prompt, schema)).toEqual({ ok: false, error });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  });
});
