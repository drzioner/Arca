"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { IconChevronLeft } from "@tabler/icons-react";
import { ClearCard } from "@/components/clear/card";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { MoneyText } from "@/components/clear/money";
import { Segmented } from "@/components/clear/segmented";
import { ClearSwitch } from "@/components/clear/switch";
import { Icon } from "@/components/icon";
import { SpendTagChip } from "@/components/spend-tag-chip";
import { formatEur } from "@/lib/format";
import type { AssignBy, AssignGroup, AssignUndo } from "@/lib/spend-tag-assign";
import type { SpendTagLite } from "@/lib/spend-tag-shared";

const PAGE = 40;

/** Gives a whole group of expenses a person in one tap, with undo. */
export function AssignView({
  by,
  groups,
  tags,
  backHref,
  hrefs,
}: {
  by: AssignBy;
  groups: AssignGroup[];
  tags: SpendTagLite[];
  backHref: string;
  hrefs: Record<AssignBy, string>;
}) {
  const t = useTranslations("insights.people.assign");
  const router = useRouter();
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [last, setLast] = useState<{ count: number; tag: string; undo: AssignUndo } | null>(null);
  const [remember, setRemember] = useState<Record<string, boolean>>({});

  async function send(method: "POST" | "DELETE", body: unknown) {
    setBusy(true);
    setFailed(false);
    const res = await fetch("/api/spend-tags/assign", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setFailed(true);
      return null;
    }
    router.refresh();
    return res.json();
  }

  async function assign(group: AssignGroup, tag: SpendTagLite) {
    const result = await send("POST", { by, key: group.key, tagId: tag.id, remember: remember[group.key] === true });
    if (result) setLast({ count: result.count, tag: tag.name, undo: result.undo });
  }

  async function undo() {
    if (last && (await send("DELETE", { undo: last.undo }))) setLast(null);
  }

  return (
    <div className="flex flex-col gap-4 pb-20">
      <Link href={backHref} className="inline-flex items-center gap-1.5 self-start text-sm font-bold text-clear-ink-2 hover:text-clear-ink">
        <IconChevronLeft size={16} aria-hidden />
        {t("back")}
      </Link>
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-bold">{t("title")}</h2>
        <p className="m-0 text-sm text-clear-ink-2">{t("hint")}</p>
      </div>
      <Segmented
        label={t("groupBy")}
        value={by}
        items={[
          { value: "merchant", label: t("byMerchant"), href: hrefs.merchant },
          { value: "category", label: t("byCategory"), href: hrefs.category },
        ]}
        className="self-start"
      />

      {failed && (
        <p role="alert" className="m-0 rounded-clear-tile bg-clear-rose px-4 py-3 text-sm font-semibold text-clear-rose-ink">{t("failed")}</p>
      )}

      {groups.length === 0 ? (
        <ClearCard className="items-center gap-2 p-8 text-center">
          <p className="m-0 text-sm text-clear-ink-2">{t("done")}</p>
        </ClearCard>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 lg:grid-cols-2 xl:grid-cols-3">
          {groups.slice(0, shown).map((group) => {
            const name = group.name ?? t("uncategorized");
            const current = tags.find((tag) => tag.id === group.categoryTagId);
            return (
              <li key={group.key} className="flex min-w-0 flex-col">
                <ClearCard className="flex-1 gap-3 p-4">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {by === "category" && <Icon iconKey={group.icon} color={group.color} size="xs" soft />}
                    <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{name}</span>
                    <span className="shrink-0 font-extrabold tabular-nums">
                      <MoneyText>{formatEur(group.total)}</MoneyText>
                    </span>
                  </div>
                  <span className="text-[13px] text-clear-muted">
                    {t("count", { count: group.count })}
                    {group.byDefault > 0 ? ` · ${t("byDefault", { count: group.byDefault })}` : ""}
                  </span>
                  <div role="group" aria-label={t("assignTo", { name })} className="flex flex-wrap gap-1.5">
                    {tags.map((tag) => (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void assign(group, tag)}
                        aria-label={t("assignGroupTo", { name, tag: tag.name })}
                        className="inline-flex h-10 cursor-pointer items-center rounded-full disabled:opacity-50"
                      >
                        <SpendTagChip name={tag.name} color={tag.color} className="h-10 px-4 text-[13px]" />
                      </button>
                    ))}
                  </div>
                  {by === "category" && group.categoryId != null && (
                    <div className="flex items-center justify-between gap-3 border-t border-clear-ground pt-3">
                      <span className="flex min-w-0 flex-col">
                        <span id={`remember-${group.key}`} className="text-[13px] font-semibold text-clear-ink-2">{t("remember")}</span>
                        {current && <span className="text-[13px] text-clear-muted">{t("currentDefault", { tag: current.name })}</span>}
                      </span>
                      <ClearSwitch
                        checked={remember[group.key] === true}
                        onCheckedChange={(v) => setRemember((r) => ({ ...r, [group.key]: v }))}
                        labelledBy={`remember-${group.key}`}
                      />
                    </div>
                  )}
                </ClearCard>
              </li>
            );
          })}
        </ul>
      )}

      {groups.length > shown && (
        <button type="button" onClick={() => setShown(shown + PAGE)} className={clearButtonVariants({ variant: "secondary" })}>
          {t("more")}
        </button>
      )}

      {last && (
        <div role="status" className="fixed inset-x-4 bottom-[calc(6rem+var(--sab))] z-40 flex items-center justify-between gap-3 rounded-clear-tile bg-clear-hero px-4 py-3 text-clear-hero-ink shadow-clear-float lg:right-8 lg:bottom-8 lg:left-auto lg:w-[420px]">
          <span className="min-w-0 text-sm font-semibold">{t("assigned", { count: last.count, tag: last.tag })}</span>
          <button type="button" disabled={busy} onClick={() => void undo()} className={clearButtonVariants({ variant: "surface", size: "sm" })}>
            {t("undo")}
          </button>
        </div>
      )}
    </div>
  );
}
