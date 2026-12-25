// The offline outbox (src/lib/offline-outbox.ts) against an in-memory store and a
// fake fetch: no browser, no IndexedDB, no network. Covers the exact semantics of the
// design: sent removes the entry, a network drop keeps it and stops the flush, 401/403
// and 5xx stop the flush and keep everything, another 4xx marks the entry rejected and
// continues, and the flush order is FIFO by createdAt.

import { describe, expect, it, vi } from "vitest";
import { callGlobalFetch, flushOutbox, OUTBOX_CHANGED_EVENT, postWithOutbox, type OutboxDeps } from "@/lib/offline-outbox";
import type { OutboxEntry, OutboxStore } from "@/lib/offline-outbox-store";

function memoryStore(): OutboxStore {
  const entries: OutboxEntry[] = [];
  return {
    async add(entry) {
      entries.push({ ...entry });
    },
    async list() {
      return entries.map((entry) => ({ ...entry })).sort((a, b) => a.createdAt - b.createdAt);
    },
    async delete(id) {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index !== -1) entries.splice(index, 1);
    },
    async update(id, patch) {
      const entry = entries.find((candidate) => candidate.id === id);
      if (entry) Object.assign(entry, patch);
    },
  };
}

type FetchCall = { url: string; key: string | null; body: unknown };

/** A fetch fake that answers call n with statuses[n] (the last one repeats), recording
 * the calls — so a test can script "first 400, then 201". */
function fakeFetch(statuses: number | number[]) {
  const queue = Array.isArray(statuses) ? [...statuses] : [statuses];
  const calls: FetchCall[] = [];
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      key: headers.get("Idempotency-Key"),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const status = queue.length > 1 ? (queue.shift() as number) : queue[0];
    return new Response(JSON.stringify({ ok: true }), { status });
  });
  return { calls, fetchFn };
}

/** A fetch fake whose every call throws — the network is down. */
function failingFetch() {
  const calls: FetchCall[] = [];
  const fetchFn = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(_input), key: headers.get("Idempotency-Key"), body: null });
    throw new TypeError("Failed to fetch");
  });
  return { calls, fetchFn };
}

function deps(store: OutboxStore, fetchFn: typeof fetch): OutboxDeps {
  return { store, fetch: fetchFn };
}

const BODY = { date: "2026-12-21", description: "Coffee", amount: 3.5, direction: "expense", type: "variabel" };

function entry(id: string, createdAt: number): OutboxEntry {
  return { id, url: "/api/transactions", body: BODY, createdAt, status: "pending", lastError: null };
}

describe("postWithOutbox", () => {
  it("sends the body and reports sent, leaving the store empty", async () => {
    const store = memoryStore();
    const { calls, fetchFn } = fakeFetch(201);

    const result = await postWithOutbox("/api/transactions", BODY, deps(store, fetchFn));

    expect(result).toEqual({ outcome: "sent" });
    expect(calls).toHaveLength(1);
    expect(calls[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[0].body).toEqual(BODY);
    expect((await store.list())).toHaveLength(0);
  });

  it("queues the entry under the generated key when the network is down", async () => {
    const store = memoryStore();
    const { calls, fetchFn } = failingFetch();

    const result = await postWithOutbox("/api/transactions", BODY, deps(store, fetchFn));

    expect(result).toEqual({ outcome: "queued", key: calls[0].key });
    const pending = await store.list();
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(calls[0].key);
    expect(pending[0].status).toBe("pending");
    expect(pending[0].body).toEqual(BODY);
  });

  it("reports failed without queueing on a 4xx", async () => {
    const store = memoryStore();
    const { fetchFn } = fakeFetch(400);

    const result = await postWithOutbox("/api/transactions", BODY, deps(store, fetchFn));

    expect(result).toEqual({ outcome: "failed", status: 400 });
    expect(await store.list()).toHaveLength(0);
  });

  it("queues the entry on a 5xx, so a resend replays instead of duplicating", async () => {
    const store = memoryStore();
    const { calls, fetchFn } = fakeFetch(503);

    const result = await postWithOutbox("/api/transactions", BODY, deps(store, fetchFn));

    expect(result).toEqual({ outcome: "queued", key: calls[0].key });
    expect(await store.list()).toHaveLength(1);
  });

  it.each([401, 403])("keeps the entry queued on a %i (session or PIN lock expired)", async (status) => {
    const store = memoryStore();
    const { calls, fetchFn } = fakeFetch(status);

    const result = await postWithOutbox("/api/transactions", BODY, deps(store, fetchFn));

    expect(result).toEqual({ outcome: "queued", key: calls[0].key });
    const pending = await store.list();
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(calls[0].key);
    expect(pending[0].status).toBe("pending");
    expect(pending[0].lastError).toBe(`HTTP ${status}`);
  });
});

describe("flushOutbox", () => {
  it("removes an entry the server accepted", async () => {
    const store = memoryStore();
    await store.add(entry("11111111-1111-4111-8111-111111111111", 1));
    const { fetchFn } = fakeFetch(201);

    const result = await flushOutbox(deps(store, fetchFn));

    expect(result).toMatchObject({ sent: 1, rejected: 0, remaining: 0, stopped: null });
    expect(await store.list()).toHaveLength(0);
  });

  it("keeps every entry and stops at the first network drop", async () => {
    const store = memoryStore();
    await store.add(entry("11111111-1111-4111-8111-111111111111", 1));
    await store.add(entry("22222222-2222-4222-8222-222222222222", 2));
    const { calls, fetchFn } = failingFetch();

    const result = await flushOutbox(deps(store, fetchFn));

    expect(result).toMatchObject({ sent: 0, remaining: 2, stopped: "network" });
    expect(calls).toHaveLength(1); // it never tried the second entry
    expect(await store.list()).toHaveLength(2);
  });

  it("keeps the entries and stops on a 401", async () => {
    const store = memoryStore();
    await store.add(entry("11111111-1111-4111-8111-111111111111", 1));
    await store.add(entry("22222222-2222-4222-8222-222222222222", 2));
    const { calls, fetchFn } = fakeFetch(401);

    const result = await flushOutbox(deps(store, fetchFn));

    expect(result).toMatchObject({ sent: 0, remaining: 2, stopped: "auth" });
    expect(calls).toHaveLength(1);
    expect(await store.list()).toHaveLength(2);
  });

  it("keeps the entries and stops on a 5xx", async () => {
    const store = memoryStore();
    await store.add(entry("11111111-1111-4111-8111-111111111111", 1));
    const { fetchFn } = fakeFetch(500);

    const result = await flushOutbox(deps(store, fetchFn));

    expect(result).toMatchObject({ sent: 0, remaining: 1, stopped: "server" });
    expect(await store.list()).toHaveLength(1);
  });

  it("marks an entry rejected on another 4xx and continues with the next one", async () => {
    const store = memoryStore();
    await store.add(entry("11111111-1111-4111-8111-111111111111", 1));
    await store.add(entry("22222222-2222-4222-8222-222222222222", 2));
    const { calls, fetchFn } = fakeFetch([400, 201]);

    const result = await flushOutbox(deps(store, fetchFn));

    expect(result).toMatchObject({ sent: 1, rejected: 1, remaining: 0, stopped: null });
    expect(calls).toHaveLength(2); // the rejected entry did not block the queue
    const left = await store.list();
    expect(left).toHaveLength(1);
    expect(left[0].id).toBe("11111111-1111-4111-8111-111111111111"); // the first stays, rejected
    expect(left[0].status).toBe("rejected");
    expect(left[0].lastError).toBe("HTTP 400");
  });

  it("sends pending entries in FIFO order by createdAt", async () => {
    const store = memoryStore();
    // Added out of order on purpose: the older entry goes first regardless.
    await store.add(entry("22222222-2222-4222-8222-222222222222", 200));
    await store.add(entry("11111111-1111-4111-8111-111111111111", 100));
    const { calls, fetchFn } = fakeFetch(201);

    await flushOutbox(deps(store, fetchFn));

    expect(calls).toHaveLength(2);
    expect(calls[0].key).toBe("11111111-1111-4111-8111-111111111111");
    expect(calls[1].key).toBe("22222222-2222-4222-8222-222222222222");
    expect(await store.list()).toHaveLength(0);
  });

  it("never sends a rejected entry again", async () => {
    const store = memoryStore();
    await store.add(entry("11111111-1111-4111-8111-111111111111", 1));
    const first = fakeFetch(400);
    await flushOutbox(deps(store, first.fetchFn));
    expect(await store.list()).toHaveLength(1);

    const second = fakeFetch(201);
    const result = await flushOutbox(deps(store, second.fetchFn));

    expect(second.calls).toHaveLength(0); // the rejected entry is skipped
    expect(result).toMatchObject({ sent: 0, rejected: 0, remaining: 0 });
  });

  it("joins a flush already running instead of resending the same entry", async () => {
    const store = memoryStore();
    const { calls, fetchFn } = fakeFetch(201);
    const deps: OutboxDeps = { store, fetch: fetchFn as unknown as typeof fetch };
    await store.add({ id: "key-1", url: "/api/transactions", body: { n: 1 }, createdAt: 1, status: "pending", lastError: null });

    const [first, second] = await Promise.all([flushOutbox(deps), flushOutbox(deps)]);

    expect(calls).toHaveLength(1);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ sent: 1, remaining: 0 });
  });

  it("still sends once when two flushes share a store but not a deps object", async () => {
    const store = memoryStore();
    const first = fakeFetch(201);
    const second = fakeFetch(201);
    await store.add(entry("key-3", 1));

    const [a, b] = await Promise.all([
      flushOutbox({ store, fetch: first.fetchFn as unknown as typeof fetch }),
      flushOutbox({ store, fetch: second.fetchFn as unknown as typeof fetch }),
    ]);

    expect(first.calls.length + second.calls.length).toBe(1);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ sent: 1, remaining: 0 });
    expect(await store.list()).toHaveLength(0);
  });

  it("announces each finished flush on window so the form can clear its notice", async () => {
    const target = new EventTarget();
    let announced = 0;
    target.addEventListener(OUTBOX_CHANGED_EVENT, () => { announced += 1; });
    vi.stubGlobal("window", target);
    try {
      const store = memoryStore();
      const { fetchFn } = fakeFetch(201);
      await store.add({ id: "key-2", url: "/api/transactions", body: {}, createdAt: 1, status: "pending", lastError: null });
      await flushOutbox({ store, fetch: fetchFn as unknown as typeof fetch });
      expect(announced).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("queues a send that hangs past the timeout instead of waiting for the network", async () => {
    const store = memoryStore();
    const hangingFetch = ((_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Timed out", "TimeoutError")));
      })) as unknown as typeof fetch;

    const result = await postWithOutbox("/api/transactions", { n: 1 }, { store, fetch: hangingFetch, timeoutMs: 20 });

    expect(result.outcome).toBe("queued");
    expect(await store.list()).toHaveLength(1);
  });

  it("does not try to send while the browser reports it is offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    try {
      const store = memoryStore();
      const { calls, fetchFn } = fakeFetch(201);
      const result = await postWithOutbox("/api/transactions", { n: 1 }, { store, fetch: fetchFn as unknown as typeof fetch });

      expect(result.outcome).toBe("queued");
      expect(calls).toHaveLength(0);
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("calls the global fetch with the window as receiver, as a browser requires", async () => {
    // A browser's fetch throws "Illegal invocation" when called as a property of another
    // object; this fake reproduces that rule.
    vi.stubGlobal("fetch", function (this: unknown) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(new Response("{}", { status: 201 }));
    });
    try {
      const response = await callGlobalFetch("/api/transactions", { method: "POST" });
      expect(response.status).toBe(201);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("makes a server-valid key where crypto.randomUUID is missing (plain http)", async () => {
    const realCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (array: Uint8Array) => realCrypto.getRandomValues(array) });
    try {
      const store = memoryStore();
      const deps: OutboxDeps = { store, fetch: (async () => { throw new TypeError("network down"); }) as unknown as typeof fetch };
      const result = await postWithOutbox("/api/transactions", { n: 1 }, deps);

      expect(result.outcome).toBe("queued");
      const key = result.outcome === "queued" ? result.key : "";
      expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
