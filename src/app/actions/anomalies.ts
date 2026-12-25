"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { dismissAnomaly } from "@/lib/anomalies";
import { isAnomalyKind, isValidAnomalyKey } from "@/lib/anomaly-rules";

/** Dismisses one proactive review finding on Home ("It's fine") for good. */
export async function dismissAnomalyAction(key: string, kind: string): Promise<{ error?: "denied" | "invalid" }> {
  const user = await getCurrentUser();
  if (!user) return { error: "denied" };
  if (!isAnomalyKind(kind) || !isValidAnomalyKey(key, kind)) return { error: "invalid" };
  const ok = await dismissAnomaly(key, kind, user.id);
  if (!ok) return { error: "invalid" };
  revalidatePath("/", "layout");
  return {};
}
