"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { dataStamp } from "@/lib/data-cache";

/**
 * Screens already visited are kept on the device (next.config staleTimes). This says
 * whether the data is still the one they were drawn from; when it is not, every kept
 * screen is dropped, so the next one is read again.
 */
export async function syncDataVersionAction(known: string | null): Promise<string | null> {
  if (!(await getCurrentUser())) return null;
  const now = dataStamp();
  if (known && known !== now) revalidatePath("/", "layout");
  return now;
}
