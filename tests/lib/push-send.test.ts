// A push as it leaves the server: signed with the stored VAPID keys and encrypted for the
// device. The request is caught at node:https, so nothing goes over the network; the body
// is opened here the way a browser does it (RFC 8291), with node:crypto only.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { pushSubscriptions, users } from "@/db/schema";
import { getVapidKeys, saveSubscription, sendPush } from "@/lib/push";
import { migrateTestDb, removeTestDb } from "../helpers/test-db";

interface Sent {
  options: https.RequestOptions & { headers: Record<string, string> };
  body: Buffer;
}

const ENDPOINT = "https://push.example.test/send/abc?device=1";
const device = crypto.createECDH("prime256v1");
device.generateKeys();
const authSecret = crypto.randomBytes(16);

let userId = 0;
let sent: Sent[] = [];
let answer = 201;

beforeAll(async () => {
  migrateTestDb();
  const [user] = await db
    .insert(users)
    .values({ email: "push@example.test", passwordHash: "x", name: "Push Test" })
    .returning({ id: users.id });
  userId = user.id;
  vi.spyOn(https, "request").mockImplementation(((options: Sent["options"], done: (res: EventEmitter) => void) => {
    const request = Object.assign(new EventEmitter(), {
      body: Buffer.alloc(0),
      write(chunk: Buffer) {
        this.body = Buffer.concat([this.body, chunk]);
      },
      end() {
        sent.push({ options, body: this.body });
        const response = Object.assign(new EventEmitter(), { statusCode: answer, headers: {} });
        done(response);
        response.emit("end");
      },
    });
    return request;
  }) as unknown as typeof https.request);
});

beforeEach(async () => {
  sent = [];
  answer = 201;
  await db.delete(pushSubscriptions);
  const keys = { p256dh: device.getPublicKey("base64url"), auth: authSecret.toString("base64url") };
  await saveSubscription(userId, { endpoint: ENDPOINT, keys }, "Test device", "nl");
});

afterAll(() => {
  vi.restoreAllMocks();
  removeTestDb();
});

const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, length: number) => Buffer.from(crypto.hkdfSync("sha256", secret, salt, info, length));

/** RFC 8291: header (salt, record size, sender key), then one aes128gcm record. */
function open(body: Buffer): string {
  const salt = body.subarray(0, 16);
  const keyLength = body[20];
  const sender = body.subarray(21, 21 + keyLength);
  const record = body.subarray(21 + keyLength);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), device.getPublicKey(), sender]);
  const secret = hkdf(device.computeSecret(sender), authSecret, info, 32);
  const key = hkdf(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const decipher = crypto.createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(record.subarray(-16));
  const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  // The padding is a 2 and any zeroes after the text.
  return plain.subarray(0, plain.lastIndexOf(2)).toString("utf8");
}

describe("sendPush", () => {
  it("sends a body that only the device can open", async () => {
    const result = await sendPush(userId, (locale) => ({ title: `Título ${locale}`, body: "€ 12", href: "/notifications", id: 7 }));
    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    const { options, body } = sent[0];
    expect(options).toMatchObject({ hostname: "push.example.test", path: "/send/abc?device=1", method: "POST" });
    expect(options.headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: 86400 });
    expect(body.includes("notifications")).toBe(false);
    expect(JSON.parse(open(body))).toEqual({ title: "Título nl", body: "€ 12", href: "/notifications", id: 7 });
  });

  it("signs with the server's stored key pair", async () => {
    await sendPush(userId, { title: "a", body: "b", href: "/", id: 1 });
    const { publicKey, subject } = await getVapidKeys();
    const [, token, sentKey] = sent[0].options.headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(sentKey).toBe(publicKey);
    const point = Buffer.from(publicKey, "base64url");
    const key = crypto.createPublicKey({
      format: "jwk",
      key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") },
    });
    const [header, claims, signature] = token.split(".");
    const valid = crypto.verify("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
    expect(valid).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ aud: "https://push.example.test", sub: subject });
  });

  it("forgets a device that the push service says is gone", async () => {
    answer = 410;
    expect(await sendPush(userId, { title: "a", body: "b", href: "/", id: 1 })).toEqual({ sent: 0, failed: 1 });
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });
});
