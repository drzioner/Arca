// What the API, server actions and client code know about a closed month: one code and
// one predicate. Pure, so client components can tell a lock failure from a generic one
// without importing the database.
export const MONTH_CLOSED = "month_closed";

function textOf(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && "message" in error && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return "";
}

/**
 * True when a thrown error is the month lock trigger. Drizzle may wrap the driver's
 * SqliteError as `cause`, so the whole chain is checked for the trigger's message/code.
 */
export function isMonthClosedError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current != null; depth++) {
    if (textOf(current).includes(MONTH_CLOSED)) return true;
    const code = (current as { code?: unknown }).code;
    if (code === MONTH_CLOSED) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
