"use server";

import bcrypt from "bcryptjs";
import { webcrypto } from "crypto";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { userAppLocks } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";

type UserAppLock = typeof userAppLocks.$inferSelect;

async function readLock(userId: number): Promise<UserAppLock | null> {
  const [row] = await db.select().from(userAppLocks).where(eq(userAppLocks.userId, userId)).limit(1);
  return row ?? null;
}

async function saveLock(userId: number, patch: Partial<Omit<UserAppLock, "userId">>): Promise<void> {
  await db.insert(userAppLocks).values({ userId, ...patch })
    .onConflictDoUpdate({ target: userAppLocks.userId, set: patch });
}

export async function getAppLockStatus(): Promise<{
  enabled: boolean;
  hasPinHash: boolean;
  hasWebAuthn: boolean;
  webAuthnCredentialId: string | null;
}> {
  const user = await getCurrentUser();
  if (!user) return { enabled: false, hasPinHash: false, hasWebAuthn: false, webAuthnCredentialId: null };

  const lock = await readLock(user.id);
  const webAuthnVal = lock?.webauthnCredential ?? null;

  let webAuthnCredentialId: string | null = null;
  if (webAuthnVal) {
    try {
      const parsed = JSON.parse(webAuthnVal);
      webAuthnCredentialId = parsed.credentialId ?? null;
    } catch { /* ignore */ }
  }

  return {
    enabled: !!lock?.enabled,
    hasPinHash: !!lock?.pinHash,
    hasWebAuthn: !!webAuthnVal,
    webAuthnCredentialId,
  };
}

export async function setAppLockEnabledAction(enabled: boolean): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "Not logged in." };
  await saveLock(user.id, { enabled });
  return {};
}

export async function setPinAction(pin: string): Promise<{ error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { error: "Not logged in." };
  if (!/^\d{4,6}$/.test(pin)) return { error: "Passcode must be 4–6 digits." };

  const hash = await bcrypt.hash(pin, 10);
  await saveLock(user.id, { pinHash: hash, pinLength: pin.length });
  return {};
}

export async function verifyPinAction(pin: string): Promise<{ valid: boolean; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { valid: false, error: "Not logged in." };
  const lock = await readLock(user.id);
  if (!lock?.enabled) return { valid: true };
  if (!lock.pinHash) return { valid: false, error: "No passcode set." };
  const pinHash = lock.pinHash;

  const valid = await bcrypt.compare(pin, pinHash);
  return { valid };
}

export async function getWebAuthnChallengeAction(): Promise<{ challenge: string }> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Not logged in.");
  const challenge = randomBytes(32).toString("base64url");
  const expiry = Date.now() + 5 * 60 * 1000;
  await saveLock(user.id, { webauthnChallenge: `${challenge}:${expiry}` });
  return { challenge };
}

export async function verifyWebAuthnAssertionAction(
  credentialId: string,
  clientDataJSONB64: string,
  authenticatorDataB64: string,
  signatureB64: string,
): Promise<{ valid: boolean; error?: string }> {
  const user = await getCurrentUser();
  if (!user) return { valid: false, error: "Not logged in." };
  const lock = await readLock(user.id);
  const challengeVal = lock?.webauthnChallenge;
  const credentialVal = lock?.webauthnCredential;

  if (!challengeVal) return { valid: false, error: "No challenge available." };
  const colonIdx = challengeVal.lastIndexOf(":");
  const storedChallenge = challengeVal.slice(0, colonIdx);
  const expiry = parseInt(challengeVal.slice(colonIdx + 1), 10);
  if (Date.now() > expiry) return { valid: false, error: "Challenge expired." };

  if (!credentialVal) return { valid: false, error: "No biometrics set up." };
  let credential: { credentialId: string; publicKeySpkiB64: string };
  try { credential = JSON.parse(credentialVal); }
  catch { return { valid: false, error: "Invalid credential." }; }

  if (credential.credentialId !== credentialId) return { valid: false, error: "Unknown credential." };

  try {
    const clientDataBuffer = Buffer.from(clientDataJSONB64, "base64");
    const clientData = JSON.parse(clientDataBuffer.toString("utf8"));

    // Verify type
    if (clientData.type !== "webauthn.get") return { valid: false, error: "Invalid type." };

    // Verify challenge (clientData.challenge is base64url)
    const clientChallenge = clientData.challenge as string;
    if (clientChallenge !== storedChallenge) return { valid: false, error: "Challenge does not match." };

    // Import stored public key (SPKI format)
    const publicKeyBuffer = Buffer.from(credential.publicKeySpkiB64, "base64");
    const publicKey = await webcrypto.subtle.importKey(
      "spki",
      publicKeyBuffer,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );

    // signed data = authenticatorData || SHA-256(clientDataJSON)
    const authDataBuffer = Buffer.from(authenticatorDataB64, "base64");
    const clientDataHash = await webcrypto.subtle.digest("SHA-256", clientDataBuffer);
    const signedData = Buffer.concat([authDataBuffer, Buffer.from(clientDataHash)]);
    const signatureBuffer = Buffer.from(signatureB64, "base64");

    const valid = await webcrypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      signatureBuffer,
      signedData,
    );

    // Invalidate used challenge
    await saveLock(user.id, { webauthnChallenge: null });

    return { valid };
  } catch {
    return { valid: false, error: "Verification failed." };
  }
}
