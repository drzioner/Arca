"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { clearButtonVariants } from "@/components/clear/button-variants";
import type { PhoneState } from "@/lib/phone-capture";

/** Pairing of the Arca Captura Android app, and the notifications it has sent. */
export function PhonePanel() {
  const t = useTranslations("settings.phone");
  const format = useFormatter();
  const [state, setState] = useState<PhoneState | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [app, setApp] = useState<string | null>(null);
  const [showPromotions, setShowPromotions] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/phone", { cache: "no-store" });
    if (!response.ok) throw new Error(`GET /api/phone ${response.status}`);
    setState(await response.json());
    setFailed(false);
  }, []);

  const run = useCallback(
    (action: () => Promise<void>) => {
      action().catch((error) => {
        console.error(error);
        setFailed(true);
      });
    },
    [],
  );

  useEffect(() => {
    run(load);
  }, [run, load]);

  async function pair() {
    const response = await fetch("/api/phone", { method: "POST" });
    if (!response.ok) throw new Error(`POST /api/phone ${response.status}`);
    const { token } = await response.json();
    const target = `arcacapture://pair?url=${encodeURIComponent(window.location.origin)}&token=${token}`;
    setLink(target);
    window.location.assign(target);
    await load();
  }

  async function remove(what: "captures" | "device") {
    const response = await fetch(`/api/phone?what=${what}`, { method: "DELETE" });
    if (!response.ok) throw new Error(`DELETE /api/phone ${response.status}`);
    setLink(null);
    await load();
  }

  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });

  const captures = state?.captures ?? [];
  const apps = [...new Set(captures.map((capture) => capture.appLabel))].sort((a, b) => a.localeCompare(b));
  // The list can be emptied or reloaded while an app is chosen.
  const chosen = app && apps.includes(app) ? app : null;
  const visible = captures.filter((capture) => (showPromotions || !capture.promo) && (!chosen || capture.appLabel === chosen));

  const chip = (label: string, value: string | null) => (
    <button
      key={value ?? ""}
      type="button"
      aria-pressed={chosen === value}
      onClick={() => setApp(value)}
      className={clearButtonVariants({ variant: chosen === value ? "primary" : "secondary", size: "md" })}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3 px-4 pt-4 pb-6">
      <p className="px-2 text-sm text-clear-ink-2">{t("intro")}</p>
      {failed && <p role="alert" className="px-2 text-sm font-bold text-clear-ink">{t("error")}</p>}
      {state && (
        <div className="space-y-3 rounded-clear-tile bg-clear-tile p-5">
          <p className="text-[15px] font-bold text-clear-ink">{state.paired ? t("paired") : t("unpaired")}</p>
          {state.paired && (
            <p className="text-sm text-clear-muted">
              {state.lastSeenAt ? t("lastSeen", { date: when(`${state.lastSeenAt.replace(" ", "T")}Z`) }) : t("neverSeen")}
            </p>
          )}
          <button type="button" onClick={() => run(pair)} className={clearButtonVariants({ variant: "primary", size: "md" })}>
            {state.paired ? t("pairAgain") : t("pair")}
          </button>
          {link && (
            <p className="text-sm text-clear-muted">
              {t("linkHint")} <a href={link} className="font-bold text-clear-ink underline">{t("openApp")}</a>
            </p>
          )}
          {state.paired && (
            <button type="button" onClick={() => run(() => remove("device"))} className="block min-h-11 text-sm font-bold text-clear-ink underline">
              {t("unpair")}
            </button>
          )}
        </div>
      )}
      {state?.paired && (
        <div className="space-y-2">
          <p className="px-2 text-[15px] font-bold text-clear-ink">{t("received", { count: state.total })}</p>
          {apps.length > 1 && (
            <div role="group" aria-label={t("filterByApp")} className="flex flex-wrap gap-2 px-2">
              {chip(t("allApps"), null)}
              {apps.map((name) => chip(name, name))}
            </div>
          )}
          {state.promotions > 0 && (
            <button type="button" onClick={() => setShowPromotions((shown) => !shown)} className="block min-h-11 px-2 text-sm font-bold text-clear-ink underline">
              {showPromotions ? t("hidePromotions") : t("showPromotions", { count: state.promotions })}
            </button>
          )}
          {state.total > 0 && visible.length === 0 && <p className="px-2 text-sm text-clear-muted">{t("nothingToShow")}</p>}
          {visible.map((capture) => (
            <div key={capture.id} className="rounded-clear-tile bg-clear-tile p-4">
              <p className="text-xs text-clear-muted">{capture.appLabel} · {when(capture.postedAt)}{capture.promo && ` · ${t("promotion")}`}</p>
              {capture.title && <p className="text-sm font-bold text-clear-ink break-words">{capture.title}</p>}
              <p className="text-sm text-clear-ink-2 break-words whitespace-pre-line">{capture.body}</p>
            </div>
          ))}
          {state.total > 0 && (
            <button type="button" onClick={() => run(() => remove("captures"))} className="min-h-11 px-2 text-sm font-bold text-clear-ink underline">
              {t("clear")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
