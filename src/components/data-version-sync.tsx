"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { syncDataVersionAction } from "@/app/actions/data-version";

// Asks, on each screen change and when the app comes back, whether anything changed
// since the kept screens were drawn: an import, a bank alert, the other person's phone.
export function DataVersionSync() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const known = useRef<string | null>(null);

  const check = useCallback(() => {
    // Offline there is nothing to ask; the kept screens are all there is.
    if (!navigator.onLine) return;
    syncDataVersionAction(known.current)
      .then((stamp) => {
        if (stamp) known.current = stamp;
      })
      .catch(() => {});
  }, []);

  useEffect(check, [check, pathname, search]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [check]);

  return null;
}
