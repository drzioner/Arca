import crypto from "crypto";

/**
 * How many wrong passwords sign-in takes, kept in memory: Arca runs as one process, and a
 * restart forgetting them is fine. An attempt is counted before the password is checked,
 * so guesses sent at the same time can't slip past the limit, and signing in clears it.
 * The second step has its own limit (MFA_MAX_ATTEMPTS in app/actions/auth.ts).
 */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 10;
/** Over all emails together, against guessing across many. Also the most entries kept. */
export const MAX_FAILURES_OVERALL = 100;

/** What an email without an account is checked against: same cost as a real hash, and the
 *  password behind it was random and thrown away. */
export const UNKNOWN_USER_HASH = "$2b$10$kCmnuyEbtLdzGQZNkUfiqO/s4SAg/8HbI1QTrx.DWPe0113tukrGu";

interface Failures {
  count: number;
  /** The first failure; the window runs from there. */
  since: number;
}

// On globalThis so every bundle and dev-mode reload shares one count.
const state = globalThis as typeof globalThis & { __arcaLoginFailures?: Map<string, Failures> };
const failures = (state.__arcaLoginFailures ??= new Map());

// Hashed: what a visitor types is not kept, and a very long "email" takes no more room.
const keyOf = (email: string) => crypto.createHash("sha256").update(email).digest("base64");

/** Counts an attempt for this email; false when it has had too many and must be refused. */
export function takeLoginAttempt(email: string, now = Date.now()): boolean {
  let overall = 0;
  for (const [key, entry] of failures) {
    if (now - entry.since >= LOGIN_WINDOW_MS) failures.delete(key);
    else overall += entry.count;
  }
  const key = keyOf(email);
  const entry = failures.get(key);
  if (overall >= MAX_FAILURES_OVERALL || (entry && entry.count >= MAX_FAILURES_PER_EMAIL)) return false;
  if (entry) entry.count += 1;
  else failures.set(key, { count: 1, since: now });
  return true;
}

export function clearLoginAttempts(email: string): void {
  failures.delete(keyOf(email));
}

export function trackedEmails(): number {
  return failures.size;
}

/** For tests. */
export function resetLoginAttempts(): void {
  failures.clear();
}
