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

const connection = () => (db as unknown as { $client: Database.Database }).$client;

/** Changes when anything is written, and with the day. data_version moves on another
 *  connection's commits, total_changes on this one's. */
export function dataStamp(): string {
  const current = connection();
  return `${current.pragma("data_version", { simple: true })}:${current.prepare("select total_changes()").pluck().get()}:${todayStr()}`;
}

/** `compute()`'s result for `key`, reused while the data and the day stay the same. The
 *  caller gets its own copy, free to sort or change. */
export async function keptUntilDataChanges<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const current = connection();
  const now = dataStamp();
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
