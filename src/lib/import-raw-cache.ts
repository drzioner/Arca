import crypto from "crypto";

// Holds an uploaded-but-unparsed file's text between the initial upload (which returns
// a column-mapping request or a card statement preview) and the follow-up call, so the
// user doesn't have to re-upload the file after mapping columns or picking the account.
// Single-user, self-hosted app — an in-memory Map with a short TTL is enough; no need
// for a DB table or Redis. The kind keeps the two flows apart: a card statement's
// extracted PDF text is only ever read by the statement confirm, a CSV only by the
// CSV ones.
const TTL_MS = 15 * 60 * 1000;
/** What the cached text is: a CSV, a card statement PDF's extracted text, or a parsed savings XLSX statement. */
export type RawImportKind = "csv" | "cardStatement" | "savingsStatement";

/**
 * The uploaded file itself, kept in memory next to its parsed text so the original can be
 * saved once the import is confirmed (lib/statement-files.ts) — never written before,
 * and dropped with the entry after the TTL. Password-protected PDFs arrive already
 * decrypted only for reading; these bytes are the upload exactly as sent (no password).
 */
export interface RawImportSource {
  bytes: Uint8Array;
  name: string;
  mimeType: string;
}
const cache = new Map<string, { text: string; kind: RawImportKind; expiresAt: number; source?: RawImportSource }>();

function evictExpired() {
  const now = Date.now();
  for (const [id, entry] of cache) {
    if (entry.expiresAt < now) cache.delete(id);
  }
}

export function cacheRawImport(text: string, kind: RawImportKind = "csv", source?: RawImportSource): string {
  evictExpired();
  const id = crypto.randomUUID();
  cache.set(id, { text, kind, expiresAt: Date.now() + TTL_MS, source });
  return id;
}

/** The original upload bytes of a cached entry, when the upload carried them. */
export function peekRawSource(rawId: string): RawImportSource | null {
  evictExpired();
  const entry = cache.get(rawId);
  return entry?.source ?? null;
}

/**
 * Read the cached upload **without consuming it**. Deliberately non-destructive: a manual
 * import can be rejected (e.g. the chosen date column doesn't parse) and the user then
 * retries with a corrected mapping against the same rawId. Deleting on read would force a
 * re-upload on every failed attempt.
 */
export function peekRawImport(rawId: string): string | null {
  const entry = peekRaw(rawId);
  return entry?.kind === "csv" ? entry.text : null;
}

/** The extracted text of a card statement PDF, for the statement flows only. */
export function peekRawStatement(rawId: string): string | null {
  const entry = peekRaw(rawId);
  return entry?.kind === "cardStatement" ? entry.text : null;
}

/** Any cached statement entry (card PDF text or parsed savings statement JSON). */
export function peekRawStatementEntry(rawId: string): { kind: "cardStatement" | "savingsStatement"; text: string } | null {
  const entry = peekRaw(rawId);
  if (!entry) return null;
  return entry.kind === "cardStatement" || entry.kind === "savingsStatement" ? { kind: entry.kind, text: entry.text } : null;
}

function peekRaw(rawId: string): { text: string; kind: RawImportKind } | null {
  evictExpired();
  const entry = cache.get(rawId);
  if (!entry) return null;
  return { text: entry.text, kind: entry.kind };
}
