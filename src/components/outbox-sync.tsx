"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { flushOutbox, outboxSummary } from "@/lib/offline-outbox";

// Empties the offline outbox (bodies queued while offline, see lib/offline-outbox.ts):
// on app open (mount), when the connection comes back (the "online" event), when the
// window regains focus or the tab becomes visible again (iOS has no Background Sync,
// so returning to the app is the only cue), and every minute. The pill only renders
// while entries are waiting or were rejected — never otherwise — so a healthy session
// shows nothing at all.

const FLUSH_INTERVAL_MS = 60_000;

export function OutboxSync() {
  const t = useTranslations("outbox");
  const [summary, setSummary] = useState({ pending: 0, rejected: 0 });

  useEffect(() => {
    let alive = true;
    const sync = async () => {
      try {
        await flushOutbox();
        const next = await outboxSummary();
        if (alive) setSummary(next);
      } catch {
        // No IndexedDB (private browsing, old browser…): the pill is a convenience,
        // never something that can break the app.
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void sync();
    };
    void sync();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => void sync(), FLUSH_INTERVAL_MS);
    return () => {
      alive = false;
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, []);

  if (summary.pending === 0 && summary.rejected === 0) return null;
  return (
    <p
      role="status"
      className="fixed top-[calc(var(--sat)+12px)] left-1/2 z-30 m-0 max-w-[calc(100vw-32px)] -translate-x-1/2 truncate rounded-full bg-clear-card px-4 py-2 text-[13px] font-bold text-clear-ink shadow-clear-float"
    >
      {summary.pending > 0
        ? t("pending", { count: summary.pending })
        : t("rejected", { count: summary.rejected })}
    </p>
  );
}
