// Notifications forwarded by a household member's phone (the Arca Captura app). They are
// only collected, to learn what each app says before any of it records money. Each person
// sees and deletes what their own phone sent.
import { createHash, randomBytes } from "node:crypto";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { captureDevices, capturedNotifications } from "@/db/schema";

const RETENTION_DAYS = 90;
const MAX_PER_DEVICE = 2000;
export const MAX_ITEMS_PER_REQUEST = 20;

// The phone drops these too; checked again so an old app version cannot store one.
const SECRET_WORDS = /\b(clave|contrase[nñ]a|c[oó]digo de (seguridad|verificaci[oó]n|acceso)|otp|token|pin|verification code|c[oó]digo es)\b/i;
const SHORT_CODE = /\b\d{4,8}\b/;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Pairs a phone for this person. Their earlier phone and what it sent are removed. */
export async function pairDevice(userId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const earlier = await db.select({ id: captureDevices.id }).from(captureDevices).where(eq(captureDevices.userId, userId));
  const [created] = await db.insert(captureDevices).values({ userId, tokenHash: hashToken(token) }).returning({ id: captureDevices.id });
  if (earlier.length > 0) {
    const ids = earlier.map((device) => device.id);
    // What was already collected stays: it moves to the new pairing.
    await db.update(capturedNotifications).set({ deviceId: created.id }).where(inArray(capturedNotifications.deviceId, ids));
    await db.delete(captureDevices).where(inArray(captureDevices.id, ids));
  }
  return token;
}

export async function deviceForToken(token: string): Promise<number | null> {
  if (!token) return null;
  const [device] = await db.select({ id: captureDevices.id }).from(captureDevices).where(eq(captureDevices.tokenHash, hashToken(token))).limit(1);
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
  captures: { id: number; appLabel: string; title: string; body: string; postedAt: string }[];
}

export async function phoneState(userId: number): Promise<PhoneState> {
  const [device] = await db.select().from(captureDevices).where(eq(captureDevices.userId, userId)).limit(1);
  if (!device) return { paired: false, lastSeenAt: null, total: 0, captures: [] };
  const mine = eq(capturedNotifications.deviceId, device.id);
  const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(capturedNotifications).where(mine);
  const captures = await db
    .select({
      id: capturedNotifications.id,
      appLabel: capturedNotifications.appLabel,
      title: capturedNotifications.title,
      body: capturedNotifications.body,
      postedAt: capturedNotifications.postedAt,
    })
    .from(capturedNotifications)
    .where(mine)
    .orderBy(desc(capturedNotifications.postedAt))
    .limit(50);
  return { paired: true, lastSeenAt: device.lastSeenAt, total, captures };
}

export async function deleteCaptures(userId: number): Promise<void> {
  await db.run(sql`DELETE FROM captured_notifications WHERE device_id IN (SELECT id FROM capture_devices WHERE user_id = ${userId})`);
}

/** Forgets the phone and everything it sent. */
export async function unpairDevice(userId: number): Promise<void> {
  await deleteCaptures(userId);
  await db.delete(captureDevices).where(eq(captureDevices.userId, userId));
}
