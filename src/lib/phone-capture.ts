// Notifications forwarded by a household member's phone (the Arca Captura app). They are
// collected to learn what each app says; only the bank's SMS record money (lib/bank-sms).
// Each person sees and deletes what their own phone sent.
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { captureDevices, capturedNotifications } from "@/db/schema";
import { isPromotion } from "@/lib/promo-notification";

const RETENTION_DAYS = 90;
const MAX_PER_DEVICE = 2000;
const SHOWN = 200;
const SHOWN_PROMOTIONS = 200;
export const MAX_ITEMS_PER_REQUEST = 20;

/** A phone sends at most 20 items a request, so this empties its whole queue in a minute. */
export const MAX_REQUESTS_PER_MINUTE = 60;

// Kept in memory like the sign-in limit (lib/login-attempts.ts): one process, and only
// paired phones are counted, so nobody else can use it up.
const requests = new Map<number, { count: number; since: number }>();

/** Counts a request of this phone; false when it has sent too many in the last minute. */
export function takeCaptureRequest(deviceId: number, now = Date.now()): boolean {
  const window = requests.get(deviceId);
  if (!window || now - window.since >= 60_000) {
    requests.set(deviceId, { count: 1, since: now });
    return true;
  }
  window.count += 1;
  return window.count <= MAX_REQUESTS_PER_MINUTE;
}

// The phone drops these too; checked again so an old app version cannot store one.
const SECRET_WORDS = /\b(clave|contrase[nñ]a|c[oó]digo de (seguridad|verificaci[oó]n|acceso)|otp|token|pin|verification code|c[oó]digo es)\b/i;
const SHORT_CODE = /\b\d{4,8}\b/;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const activeDeviceOf = (userId: number) => and(eq(captureDevices.userId, userId), isNull(captureDevices.revokedAt));

async function revoke(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await db.update(captureDevices).set({ revokedAt: sql`(datetime('now'))` }).where(inArray(captureDevices.id, ids));
}

/** Pairs a phone for this person; their earlier one stops being accepted. */
export async function pairDevice(userId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const earlier = (await db.select({ id: captureDevices.id }).from(captureDevices).where(activeDeviceOf(userId))).map((device) => device.id);
  const [created] = await db.insert(captureDevices).values({ userId, tokenHash: hashToken(token) }).returning({ id: captureDevices.id });
  // What was already collected stays: it moves to the new pairing.
  if (earlier.length > 0) await db.update(capturedNotifications).set({ deviceId: created.id }).where(inArray(capturedNotifications.deviceId, earlier));
  await revoke(earlier);
  return token;
}

export async function deviceForToken(token: string): Promise<number | null> {
  if (!token) return null;
  const [device] = await db
    .select({ id: captureDevices.id })
    .from(captureDevices)
    .where(and(eq(captureDevices.tokenHash, hashToken(token)), isNull(captureDevices.revokedAt)))
    .limit(1);
  return device?.id ?? null;
}

interface Item {
  app: string;
  appLabel: string;
  title: string;
  body: string;
  postedAt: string;
}

function parseItem(value: unknown): Item | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.app !== "string" || typeof v.appLabel !== "string" || typeof v.title !== "string" || typeof v.text !== "string") return null;
  if (typeof v.postedAt !== "number" || !Number.isFinite(v.postedAt) || v.postedAt <= 0 || v.postedAt > 4e12) return null;
  const app = v.app.trim().slice(0, 200);
  const body = v.text.trim().slice(0, 1000);
  const title = v.title.trim().slice(0, 200);
  if (!app || !body) return null;
  const all = `${title} ${body}`;
  if (SECRET_WORDS.test(all) && SHORT_CODE.test(all)) return null;
  return { app, appLabel: v.appLabel.trim().slice(0, 100) || app, title, body, postedAt: new Date(v.postedAt).toISOString() };
}

/** Stores what a phone sent; invalid, secret and repeated items are skipped. */
export async function saveCaptures(deviceId: number, items: unknown[]): Promise<number> {
  let saved = 0;
  for (const item of items.slice(0, MAX_ITEMS_PER_REQUEST).map(parseItem)) {
    if (!item) continue;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([item.app, item.title, item.body, item.postedAt.slice(0, 16)]))
      .digest("hex");
    const inserted = await db
      .insert(capturedNotifications)
      .values({ deviceId, ...item, fingerprint })
      .onConflictDoNothing()
      .returning({ id: capturedNotifications.id });
    saved += inserted.length;
  }
  await db.update(captureDevices).set({ lastSeenAt: sql`(datetime('now'))` }).where(eq(captureDevices.id, deviceId));
  await db
    .delete(capturedNotifications)
    .where(sql`${capturedNotifications.receivedAt} < datetime('now', ${`-${RETENTION_DAYS} days`})`);
  await db.run(sql`DELETE FROM captured_notifications WHERE device_id = ${deviceId} AND id NOT IN
    (SELECT id FROM captured_notifications WHERE device_id = ${deviceId} ORDER BY id DESC LIMIT ${MAX_PER_DEVICE})`);
  return saved;
}

export interface PhoneState {
  paired: boolean;
  lastSeenAt: string | null;
  total: number;
  /** Advertising among all that was received, also beyond what `captures` carries. */
  promotions: number;
  /** Newest first, with their own limits so advertising cannot push out the rest. */
  captures: { id: number; appLabel: string; title: string; body: string; postedAt: string; promo: boolean }[];
}

/** The paired phone of a person, if any. */
export async function activeDeviceId(userId: number): Promise<number | null> {
  const [device] = await db.select({ id: captureDevices.id }).from(captureDevices).where(activeDeviceOf(userId)).limit(1);
  return device?.id ?? null;
}

export async function phoneState(userId: number): Promise<PhoneState> {
  const [device] = await db.select().from(captureDevices).where(activeDeviceOf(userId)).limit(1);
  if (!device) return { paired: false, lastSeenAt: null, total: 0, promotions: 0, captures: [] };
  const mine = eq(capturedNotifications.deviceId, device.id);
  const rows = await db
    .select({
      id: capturedNotifications.id,
      appLabel: capturedNotifications.appLabel,
      title: capturedNotifications.title,
      body: capturedNotifications.body,
      postedAt: capturedNotifications.postedAt,
      modelAd: capturedNotifications.modelAd,
    })
    .from(capturedNotifications)
    .where(mine)
    .orderBy(desc(capturedNotifications.postedAt));
  const all = rows.map(({ modelAd, ...row }) => ({ ...row, promo: isPromotion(row.title, row.body, modelAd) }));
  let others = 0;
  let promotions = 0;
  const captures = all.filter((capture) => (capture.promo ? promotions++ < SHOWN_PROMOTIONS : others++ < SHOWN));
  return { paired: true, lastSeenAt: device.lastSeenAt, total: all.length, promotions, captures };
}

export async function deleteCaptures(userId: number): Promise<void> {
  await db.run(sql`DELETE FROM captured_notifications WHERE device_id IN (SELECT id FROM capture_devices WHERE user_id = ${userId})`);
}

/** Stops accepting the phone and deletes everything it sent. */
export async function unpairDevice(userId: number): Promise<void> {
  await deleteCaptures(userId);
  const active = await db.select({ id: captureDevices.id }).from(captureDevices).where(activeDeviceOf(userId));
  await revoke(active.map((device) => device.id));
}
