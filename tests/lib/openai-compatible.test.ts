import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiSchema } from "@/lib/ai-schema";
import {
  OPENCODE_USER_AGENT,
  apiBase,
  buildRequestHeaders,
  chatCompletion,
  generateLocalJson,
  isOpenCodeUrl,
  listLocalModels,
  normalizeBaseUrl,
} from "@/lib/openai-compatible";

type Call = { url: string; init: RequestInit | undefined; body: Record<string, unknown> | null };

/** A fake fetch that answers each call with the next handler's response, and records the calls. */
function fakeFetch(...handlers: ((call: Call) => Response | Promise<Response>)[]) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
    calls.push(call);
    const handler = handlers[Math.min(calls.length - 1, handlers.length - 1)];
    return handler(call);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const answer = (content: string) => json({ choices: [{ message: { role: "assistant", content } }] });

const config = { baseUrl: "http://192.168.2.10:11434", model: "llama3.1:8b", apiKey: null };
const prompt = { system: "Sort these.", user: "1 | Albert Heijn | out | 12.50" };
const okSchema: AiSchema = { type: "OBJECT", properties: { ok: { type: "BOOLEAN" } }, required: ["ok"] };
const listSchema: AiSchema = {
  type: "ARRAY",
  items: { type: "OBJECT", properties: { id: { type: "INTEGER" }, categoryId: { type: "INTEGER" } }, required: ["id", "categoryId"] },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("token cap", () => {
  it("sends max_tokens only when the caller asks for it", async () => {
    const calls = fakeFetch(answer("TOTAL 38,200"));
    await chatCompletion(config, [{ role: "user", content: "Text Recognition:" }], null, 1000, { maxTokens: 1024 });
    expect(calls[0].body?.max_tokens).toBe(1024);

    const plain = fakeFetch(answer("ok"));
    await chatCompletion(config, [{ role: "user", content: "hola" }], null, 1000);
    expect(plain[0].body).not.toHaveProperty("max_tokens");
  });
});

describe("addresses", () => {
  it("normalises what is typed", () => {
    expect(normalizeBaseUrl("http://192.168.2.10:11434/")).toBe("http://192.168.2.10:11434");
    expect(normalizeBaseUrl("  192.168.2.10:1234 ")).toBe("http://192.168.2.10:1234");
    expect(normalizeBaseUrl("https://ai.home.lan/v1/")).toBe("https://ai.home.lan/v1");
    expect(normalizeBaseUrl("")).toBeNull();
    expect(normalizeBaseUrl("ftp://nas/models")).toBeNull();
    expect(normalizeBaseUrl("http://")).toBeNull();
  });

  it("appends /v1 only when it is missing", () => {
    expect(apiBase("http://host:11434")).toBe("http://host:11434/v1");
    expect(apiBase("http://host:1234/v1")).toBe("http://host:1234/v1");
  });
});

describe("generateLocalJson", () => {
  it("sends a chat-completions request with the schema and returns the JSON", async () => {
    const calls = fakeFetch(answer('{"ok": true}'));
    const result = await generateLocalJson(config, prompt, okSchema);
    expect(result).toEqual({ ok: true, value: { ok: true }, model: "llama3.1:8b" });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://192.168.2.10:11434/v1/chat/completions");
    const body = calls[0].body!;
    expect(body.model).toBe("llama3.1:8b");
    expect(body.temperature).toBe(0);
    expect(body.response_format).toMatchObject({ type: "json_schema", json_schema: { name: "answer", strict: true, schema: { type: "object" } } });
    const messages = body.messages as { role: string; content: string }[];
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(messages[0].content).toContain("Answer with JSON only, matching this JSON schema");
    expect(messages[1].content).toBe(prompt.user);
    // No key saved: no Authorization header.
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("sends the key as a Bearer token when one is set", async () => {
    const calls = fakeFetch(answer('{"ok": true}'));
    await generateLocalJson({ ...config, apiKey: "sk-local" }, prompt, okSchema);
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-local");
  });

  it("reads an answer wrapped in code fences", async () => {
    fakeFetch(answer('```json\n{"ok": true}\n```'));
    expect(await generateLocalJson(config, prompt, okSchema)).toMatchObject({ ok: true, value: { ok: true } });
  });

  it("wraps an array schema in an object on the wire and unwraps the answer", async () => {
    const calls = fakeFetch(answer('{"items": [{"id": 1, "categoryId": 4}]}'));
    const result = await generateLocalJson(config, prompt, listSchema);
    expect(result).toMatchObject({ ok: true, value: [{ id: 1, categoryId: 4 }] });
    const format = calls[0].body!.response_format as { json_schema: { schema: { type: string; required: string[] } } };
    expect(format.json_schema.schema.type).toBe("object");
    expect(format.json_schema.schema.required).toEqual(["items"]);
  });

  it("accepts a bare array when the model skipped the wrapper", async () => {
    fakeFetch(answer('[{"id": 2, "categoryId": 5}]'));
    expect(await generateLocalJson(config, prompt, listSchema)).toMatchObject({ ok: true, value: [{ id: 2, categoryId: 5 }] });
  });

  it("retries once with the problem when the answer doesn't fit, then succeeds", async () => {
    const calls = fakeFetch(answer('{"okay": "yes"}'), answer('{"ok": true}'));
    const result = await generateLocalJson(config, prompt, okSchema);
    expect(result).toMatchObject({ ok: true, value: { ok: true } });
    expect(calls).toHaveLength(2);
    const retryUser = (calls[1].body!.messages as { content: string }[])[1].content;
    expect(retryUser).toContain(prompt.user);
    expect(retryUser).toContain('missing "ok"');
  });

  it("gives up with badResponse after two unusable answers", async () => {
    const calls = fakeFetch(answer("I think the answer is yes."));
    expect(await generateLocalJson(config, prompt, okSchema)).toEqual({ ok: false, error: "badResponse" });
    expect(calls).toHaveLength(2);
  });

  it("maps a refused key to invalidKey", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeFetch(json({ error: { message: "Unauthorized" } }, 401));
    expect(await generateLocalJson(config, prompt, okSchema)).toEqual({ ok: false, error: "invalidKey" });
  });

  it("maps a missing model to modelUnavailable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeFetch(json({ error: { message: 'model "llama3.1:8b" not found, try pulling it first' } }, 404));
    expect(await generateLocalJson(config, prompt, okSchema)).toEqual({ ok: false, error: "modelUnavailable" });
  });

  it("maps a timeout to timeout and a refused connection to unavailable", async () => {
    fakeFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    expect(await generateLocalJson(config, prompt, okSchema)).toEqual({ ok: false, error: "timeout" });

    fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect(await generateLocalJson(config, prompt, okSchema)).toEqual({ ok: false, error: "unavailable" });
  });

  it("maps HTTP 429 to rateLimited", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeFetch(json({ error: { message: "GoUsageLimitError" } }, 429));
    expect(await generateLocalJson(config, prompt, okSchema)).toEqual({ ok: false, error: "rateLimited" });
  });

  it("passes a timeout signal to every request", async () => {
    const calls = fakeFetch(answer('{"ok": true}'));
    await generateLocalJson(config, prompt, okSchema);
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("chatCompletion", () => {
  it("sends once more without response_format when the server refuses it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(json({ error: "response_format is not supported" }, 400), answer('{"ok": true}'));
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], { type: "json_object" });
    expect(result).toEqual({ ok: true, text: '{"ok": true}' });
    expect(calls).toHaveLength(2);
    expect(calls[0].body!.response_format).toEqual({ type: "json_object" });
    expect(calls[1].body!.response_format).toBeUndefined();
  });
});

describe("listLocalModels", () => {
  it("reads the OpenAI model list", async () => {
    const calls = fakeFetch(json({ object: "list", data: [{ id: "qwen2.5:7b" }, { id: "llama3.1:8b" }, { id: "llama3.1:8b" }] }));
    expect(await listLocalModels(config)).toEqual({ ok: true, value: ["llama3.1:8b", "qwen2.5:7b"] });
    expect(calls[0].url).toBe("http://192.168.2.10:11434/v1/models");
  });

  it("falls back to Ollama's own list when /v1/models fails", async () => {
    const calls = fakeFetch(json({}, 404), json({ models: [{ name: "llava:latest" }, { name: "llama3.1:8b" }] }));
    expect(await listLocalModels({ baseUrl: "http://host:11434/v1", apiKey: null })).toEqual({ ok: true, value: ["llama3.1:8b", "llava:latest"] });
    expect(calls.map((c) => c.url)).toEqual(["http://host:11434/v1/models", "http://host:11434/api/tags"]);
  });

  it("stops at a refused key instead of trying Ollama's list", async () => {
    const calls = fakeFetch(json({}, 401));
    expect(await listLocalModels({ baseUrl: "http://host:1234", apiKey: "wrong" })).toEqual({ ok: false, error: "invalidKey" });
    expect(calls).toHaveLength(1);
  });

  it("reports unavailable when neither list answers", async () => {
    fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    expect(await listLocalModels(config)).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("OpenCode Go headers", () => {
  it("matches only HTTPS opencode.ai and its subdomains and upgrades opencode.ai URLs", () => {
    expect(isOpenCodeUrl("https://opencode.ai/zen/go/v1/chat/completions")).toBe(true);
    expect(isOpenCodeUrl("https://api.opencode.ai/v1/chat/completions")).toBe(true);
    expect(isOpenCodeUrl("http://opencode.ai/zen/go/v1/chat/completions")).toBe(false);
    expect(isOpenCodeUrl("http://api.opencode.ai/v1/chat/completions")).toBe(false);
    expect(isOpenCodeUrl("https://not-opencode.ai/v1/chat/completions")).toBe(false);
    expect(isOpenCodeUrl("https://opencode.ai.example.com/v1/chat/completions")).toBe(false);
    expect(isOpenCodeUrl("http://192.168.1.10:11434/v1/chat/completions")).toBe(false);

    expect(normalizeBaseUrl("opencode.ai/zen/go/v1")).toBe("https://opencode.ai/zen/go/v1");
    expect(normalizeBaseUrl("http://opencode.ai/zen/go/v1/")).toBe("https://opencode.ai/zen/go/v1");
    expect(normalizeBaseUrl("http://api.opencode.ai/v1")).toBe("https://api.opencode.ai/v1");
    expect(normalizeBaseUrl("192.168.1.10:11434")).toBe("http://192.168.1.10:11434");
  });

  it("sends x-opencode-session and generic User-Agent only to opencode.ai", async () => {
    const opencodeCalls = fakeFetch(answer('{"ok": true}'));
    await generateLocalJson(
      { baseUrl: "https://opencode.ai/zen/go/v1", model: "hy4-flash", apiKey: "sk-oc-test", opencodeSessionId: "ses_arca_fixed123" },
      prompt,
      okSchema,
    );
    expect(opencodeCalls[0].url).toBe("https://opencode.ai/zen/go/v1/chat/completions");
    const ocHeaders = opencodeCalls[0].init?.headers as Record<string, string>;
    expect(ocHeaders.Authorization).toBe("Bearer sk-oc-test");
    expect(ocHeaders["x-opencode-session"]).toBe("ses_arca_fixed123");
    expect(ocHeaders["User-Agent"]).toBe(OPENCODE_USER_AGENT);
    expect(ocHeaders["User-Agent"]).toMatch(/^arca\/\d+\.\d+\.\d+/);
    expect(ocHeaders["User-Agent"]).not.toContain("@");

    // Without a provided session id, generates a random one per request for opencode.ai.
    const generated = buildRequestHeaders("https://opencode.ai/zen/go/v1/chat/completions", "sk-oc-test");
    expect(generated["x-opencode-session"]).toMatch(/^ses_arca_[0-9a-f]{24}$/);

    // Non-opencode hosts must never receive x-opencode-session or the custom User-Agent.
    const otherCalls = fakeFetch(answer('{"ok": true}'));
    await generateLocalJson(
      { baseUrl: "https://api.example.com/v1", model: "gpt-like", apiKey: "sk-other", opencodeSessionId: "ses_arca_fixed123" },
      prompt,
      okSchema,
    );
    const otherHeaders = otherCalls[0].init?.headers as Record<string, string>;
    expect(otherHeaders.Authorization).toBe("Bearer sk-other");
    expect(otherHeaders["x-opencode-session"]).toBeUndefined();
    expect(otherHeaders["User-Agent"]).toBeUndefined();

    // Lookalike host must not receive OpenCode headers either.
    const lookalike = buildRequestHeaders("https://not-opencode.ai/zen/go/v1/chat/completions", "sk-other", "ses_arca_fixed123");
    expect(lookalike["x-opencode-session"]).toBeUndefined();
    expect(lookalike["User-Agent"]).toBeUndefined();
  });
});

describe("reasoning effort", () => {
  const cloudflare = { baseUrl: "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1", apiKey: "token" };

  it("asks gpt-oss on Cloudflare to think less, and nobody else", async () => {
    const calls = fakeFetch(answer("ok"));
    await chatCompletion({ ...cloudflare, model: "@cf/openai/gpt-oss-120b" }, [{ role: "user", content: "hola" }], null);
    await chatCompletion({ ...cloudflare, model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" }, [{ role: "user", content: "hola" }], null);
    await chatCompletion(config, [{ role: "user", content: "hola" }], null);
    expect(calls.map((c) => c.body?.reasoning_effort)).toEqual(["low", undefined, undefined]);
  });

  it("sends the effort the caller asks for, and nothing when it doesn't", async () => {
    const calls = fakeFetch(answer("ok"));
    await chatCompletion(config, [{ role: "user", content: "hola" }], null, 1000, { reasoningEffort: "none" });
    await chatCompletion(config, [{ role: "user", content: "hola" }], null, 1000);
    expect(calls.map((c) => c.body?.reasoning_effort)).toEqual(["none", undefined]);
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
  });

  it.each([400, 422])("asks again without reasoning_effort when the server rejects it (HTTP %i)", async (status) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(json({ error: { message: "reasoning_effort is not supported by this model" } }, status), answer("ok"));
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], null, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: true, text: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[0].body?.reasoning_effort).toBe("none");
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
  });

  it("drops response_format too when the server rejects both in turn", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(
      json({ error: { message: "reasoning_effort is not supported" } }, 400),
      json({ error: { message: "response_format is not supported" } }, 400),
      answer("ok"),
    );
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], { type: "json_object" }, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: true, text: "ok" });
    expect(calls).toHaveLength(3);
    expect(calls[0].body).toMatchObject({ reasoning_effort: "none", response_format: { type: "json_object" } });
    expect(calls[1].body).toMatchObject({ response_format: { type: "json_object" } });
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
    expect(calls[2].body).not.toHaveProperty("response_format");
    expect(calls[2].body).not.toHaveProperty("reasoning_effort");
  });

  it("gives up after three requests when the server refuses everything", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(
      json({ error: { message: "reasoning_effort is not supported" } }, 400),
      json({ error: { message: "response_format is not supported" } }, 400),
      json({ error: { message: "still not supported" } }, 400),
    );
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], { type: "json_object" }, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: false, error: "badResponse" });
    expect(calls).toHaveLength(3);
  });

  it("asks again without reasoning_effort when the error names it in `param`", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(json({ error: { message: "invalid value", param: "reasoning_effort" } }, 400), answer("ok"));
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], { type: "json_object" }, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: true, text: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toMatchObject({ reasoning_effort: "none", response_format: { type: "json_object" } });
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
    expect(calls[1].body?.response_format).toEqual({ type: "json_object" });
  });

  it("drops reasoning_effort first when the server names no field at all", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(json({ error: { message: "Extra inputs are not permitted" } }, 400), answer("ok"));
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], { type: "json_object" }, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: true, text: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toMatchObject({ reasoning_effort: "none", response_format: { type: "json_object" } });
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
    expect(calls[1].body?.response_format).toEqual({ type: "json_object" });
  });

  it("drops response_format first when the server names that field", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(json({ error: { message: "response_format is not supported" } }, 400), answer("ok"));
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], { type: "json_object" }, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: true, text: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toMatchObject({ reasoning_effort: "none", response_format: { type: "json_object" } });
    expect(calls[1].body).not.toHaveProperty("response_format");
    expect(calls[1].body?.reasoning_effort).toBe("none");
  });

  it("asks again without reasoning_effort on a generic error even without a response_format", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const calls = fakeFetch(json({ error: { message: "Extra inputs are not permitted" } }, 400), answer("ok"));
    const result = await chatCompletion(config, [{ role: "user", content: "hi" }], null, 1000, { reasoningEffort: "none" });
    expect(result).toEqual({ ok: true, text: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[0].body?.reasoning_effort).toBe("none");
    expect(calls[1].body).not.toHaveProperty("reasoning_effort");
  });
});

describe("generateLocalJson options", () => {
  it("forwards the timeout and the reasoning effort", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const calls = fakeFetch(answer('{"ok": true}'));
    await generateLocalJson(config, prompt, okSchema, { timeoutMs: 1234, reasoningEffort: "none" });
    expect(timeout).toHaveBeenCalledWith(1234);
    expect(calls[0].body?.reasoning_effort).toBe("none");
  });

  it("uses the default timeout and no effort when nothing is asked for", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const calls = fakeFetch(answer('{"ok": true}'));
    await generateLocalJson(config, prompt, okSchema);
    expect(timeout).toHaveBeenCalledWith(60_000);
    expect(calls[0].body).not.toHaveProperty("reasoning_effort");
  });
});
