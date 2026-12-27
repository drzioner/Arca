// The heavy figures (bill statuses, Libre) read thousands of rows and are asked for on
// most screens. They are kept until the database changes or the day does, so moving
// between screens computes nothing twice. Anything written — by this process or another —
// starts over.
import type Database from "better-sqlite3";
import { db } from "@/db";
import { todayStr } from "@/lib/date-range";

let stamp = "";
let client: Database.Database | null = null;
const kept = new Map<string, Promise<unknown>>();

/** `compute()`'s result for `key`, reused while the data and the day stay the same. The
 *  caller gets its own copy, free to sort or change. */
export async function keptUntilDataChanges<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const current = (db as unknown as { $client: Database.Database }).$client;
  // data_version moves on another connection's commits, total_changes on this one's.
  const now = `${current.pragma("data_version", { simple: true })}:${current.prepare("select total_changes()").pluck().get()}:${todayStr()}`;
  if (now !== stamp || current !== client) {
    kept.clear();
    stamp = now;
    client = current;
  }
  let result = kept.get(key) as Promise<T> | undefined;
  if (!result) {
    result = compute();
    kept.set(key, result);
    result.catch(() => kept.delete(key));
  }
  return structuredClone(await result);
}
