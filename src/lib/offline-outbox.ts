// The offline outbox for transaction creates (phase 1, design: the offline queue
// analysis). postWithOutbox() sends a body with a freshly generated Idempotency-Key;
// if the network (or a 5xx) makes the send impossible, it keeps the body in the outbox
// store under that key and reports "queued". flushOutbox() later resends the queued
// bodies in order; the server (POST /api/transactions) replays the stored response for
// a key it has already seen, so a resend can never create the transaction twice.
//
// Both functions take the store and fetch as parameters (deps), so they are testable
// without a browser; the app passes the IndexedDB store and the global fetch.

import { defaultOutboxStore, type OutboxEntry, type OutboxStore } from "./offline-outbox-store";

export type { OutboxEntry, OutboxStatus, OutboxStore } from "./offline-outbox-store";

/** What postWithOutbox did with the body. */
export type OutboxPostResult =
  | { outcome: "sent" }
  | { outcome: "queued"; key: string }
  | { outcome: "failed"; status: number; reason?: string };

export interface OutboxDeps {
  store: OutboxStore;
  fetch: typeof fetch;
  /** How long one send may wait before it counts as a dropped connection. */
  timeoutMs?: number;
}

/** Without a limit, a request with no route can hang for about a minute while the form
 * shows "Saving…". Eight seconds is far longer than a healthy send takes. */
export const SEND_TIMEOUT_MS = 8_000;

export interface OutboxFlushResult {
  /** Entries the server accepted (2xx); removed from the outbox. */
  sent: number;
  /** Entries a permanent 4xx rejected; kept but never resent. */
  rejected: number;
  /** Entries still pending (waiting to be sent) after this flush; rejected ones are
   * kept in the store but never resent. */
  remaining: number;
  /** Why the flush stopped early, if it did. */
  stopped: "network" | "auth" | "server" | null;
}

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

function postInit(key: string, body: unknown, timeoutMs: number): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", [IDEMPOTENCY_KEY_HEADER]: key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  };
}

/** The browser says it is offline: there is no point waiting for a send to fail. */
function browserIsOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** Calls the global fetch with the window as receiver. A browser rejects a fetch that is
 * called as a property of another object ("Illegal invocation"), and postWithOutbox would
 * read that as a dropped network and queue every request without sending it. */
export function callGlobalFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

function defaultDeps(): OutboxDeps {
  return { store: defaultOutboxStore(), fetch: callGlobalFetch };
}

/** A random UUID v4 for the Idempotency-Key. crypto.randomUUID() is missing outside a
 * secure context (plain http on the LAN or a Tailscale address), so this uses only
 * getRandomValues, which every context has. */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Sends body to url now, or queues it under a new key when that is impossible. */
export async function postWithOutbox(url: string, body: unknown, deps: OutboxDeps = defaultDeps()): Promise<OutboxPostResult> {
  const key = newIdempotencyKey();
  const timeoutMs = deps.timeoutMs ?? SEND_TIMEOUT_MS;
  let response: Response;
  try {
    if (browserIsOffline()) throw new TypeError("Browser is offline");
    response = await deps.fetch(url, postInit(key, body, timeoutMs));
  } catch {
    // Network down: keep the body under the same key, so the flush resend (with the
    // same Idempotency-Key) can never create the transaction twice.
    await queueEntry(deps.store, key, url, body, null);
    return { outcome: "queued", key };
  }
  if (response.ok) return { outcome: "sent" };
  if (response.status >= 500 || response.status === 401 || response.status === 403) {
    // The server is up but failing, or the session/PIN lock expired. The expense was not
    // stored, so keep it under the same key — the resend replays the stored response
    // instead of duplicating. A 401/403 stays pending and the pill shows it as waiting.
    await queueEntry(deps.store, key, url, body, `HTTP ${response.status}`);
    return { outcome: "queued", key };
  }
  // Any other 4xx is a rejected request (validation, month closed…): resending would
  // fail the same way. The server's error code lets the screen show the right message.
  let reason: string | undefined;
  try {
    const parsed = (await response.clone().json()) as { error?: unknown };
    if (typeof parsed?.error === "string") reason = parsed.error;
  } catch {
    // No JSON body: the screen falls back to its generic failure message.
  }
  return reason ? { outcome: "failed", status: response.status, reason } : { outcome: "failed", status: response.status };
}

async function queueEntry(store: OutboxStore, key: string, url: string, body: unknown, lastError: string | null) {
  const entry: OutboxEntry = { id: key, url, body, createdAt: Date.now(), status: "pending", lastError };
  await store.add(entry);
}

/** Event fired on window after every flush, so a screen that showed "saved on this
 * phone" can clear that notice once nothing is pending. */
export const OUTBOX_CHANGED_EVENT = "arca:outbox-changed";

function notifyOutboxChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OUTBOX_CHANGED_EVENT));
}

/** Sends every pending entry, oldest first, and stops at the first failure that a
 * retry could still fix: a network drop, a 5xx (server down) or a 401/403 (sign-in
 * needed). A different 4xx is permanent: the entry is marked rejected and the flush
 * moves on to the next one. A flush already running for the same store is joined, not
 * repeated: two concurrent flushes could resend one entry twice at the same moment. */
const flushesInProgress = new WeakMap<OutboxStore, Promise<OutboxFlushResult>>();

export function flushOutbox(deps: OutboxDeps = defaultDeps()): Promise<OutboxFlushResult> {
  const running = flushesInProgress.get(deps.store);
  if (running) return running;
  const flush = runFlush(deps).finally(() => {
    flushesInProgress.delete(deps.store);
    notifyOutboxChanged();
  });
  flushesInProgress.set(deps.store, flush);
  return flush;
}

async function runFlush(deps: OutboxDeps): Promise<OutboxFlushResult> {
  const entries = (await deps.store.list()).filter((entry) => entry.status === "pending");
  let sent = 0;
  let rejected = 0;
  let stopped: OutboxFlushResult["stopped"] = null;
  for (const entry of entries) {
    let response: Response;
    try {
      response = await deps.fetch(entry.url, postInit(entry.id, entry.body, deps.timeoutMs ?? SEND_TIMEOUT_MS));
    } catch (error) {
      await deps.store.update(entry.id, { lastError: error instanceof Error ? error.message : "Network error" });
      stopped = "network";
      break; // The connection is down: stop here and keep the rest for the next flush.
    }
    if (response.ok) {
      await deps.store.delete(entry.id);
      sent += 1;
      continue;
    }
    if (response.status >= 500 || response.status === 401 || response.status === 403) {
      await deps.store.update(entry.id, { lastError: `HTTP ${response.status}` });
      stopped = response.status >= 500 ? "server" : "auth";
      break; // The server is down or the session ended: keep everything.
    }
    await deps.store.update(entry.id, { status: "rejected", lastError: await rejectReason(response) });
    rejected += 1;
  }
  const summary = await outboxSummary(deps);
  return { sent, rejected, remaining: summary.pending, stopped };
}

/** The server's error message when it gave one we can show, "HTTP n" otherwise. */
async function rejectReason(response: Response): Promise<string> {
  const fallback = `HTTP ${response.status}`;
  let text: string;
  try {
    text = await response.text();
  } catch {
    return fallback;
  }
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    if (text) return text.slice(0, 200);
  }
  return fallback;
}

/** How many entries are waiting ("pending") and how many were permanently rejected. */
export async function outboxSummary(deps: OutboxDeps = defaultDeps()): Promise<{ pending: number; rejected: number }> {
  const entries = await deps.store.list();
  let pending = 0;
  let rejected = 0;
  for (const entry of entries) {
    if (entry.status === "pending") pending += 1;
    else if (entry.status === "rejected") rejected += 1;
  }
  return { pending, rejected };
}
