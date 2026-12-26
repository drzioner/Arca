"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { IconArrowDown, IconArrowUp, IconCheck, IconPencil, IconPlus, IconTags, IconTrash } from "@tabler/icons-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ClearDialogFooter, ClearDialogHeader } from "@/components/clear/dialog-chrome";
import { ClearField, ClearInput } from "@/components/clear/field";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { useConfirm } from "@/components/clear/confirm-dialog";
import { PanelHeader } from "@/components/settings/settings-panel-chrome";
import { SettingsEmpty } from "@/components/settings/settings-ui";
import { SpendTagChip } from "@/components/spend-tag-chip";
import { SpendTagPicker } from "@/components/spend-tag-picker";
import { SPEND_TAG_COLOR_PRESETS } from "@/lib/spend-tag-shared";
import { cn } from "@/lib/utils";
import type { SpendTag } from "@/db/schema";

type Draft = { id: number | null; name: string; color: string };

export function SpendTagsClient({ initialTags, defaultTagId }: { initialTags: SpendTag[]; defaultTagId: number | null }) {
  const t = useTranslations("settings.spendTags");
  const tPanels = useTranslations("settings.panels");
  const router = useRouter();
  const confirm = useConfirm();

  const [tags, setTags] = useState<SpendTag[]>(initialTags);
  const [prevInitial, setPrevInitial] = useState(initialTags);
  if (initialTags !== prevInitial) {
    setPrevInitial(initialTags);
    setTags(initialTags);
  }

  const [fallback, setFallback] = useState(defaultTagId);
  const [prevDefault, setPrevDefault] = useState(defaultTagId);
  if (defaultTagId !== prevDefault) {
    setPrevDefault(defaultTagId);
    setFallback(defaultTagId);
  }

  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openNew() {
    setError(null);
    const nextColor = SPEND_TAG_COLOR_PRESETS[tags.length % SPEND_TAG_COLOR_PRESETS.length];
    setDraft({ id: null, name: "", color: nextColor });
  }

  function openEdit(tag: SpendTag) {
    setError(null);
    setDraft({ id: tag.id, name: tag.name, color: tag.color ?? SPEND_TAG_COLOR_PRESETS[0] });
  }

  async function saveDraft() {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setError(t("nameRequired"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/spend-tags", {
        method: draft.id == null ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft.id == null ? { name, color: draft.color } : { id: draft.id, name, color: draft.color }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? t("saveFailed"));
      }
      const saved: SpendTag = await res.json();
      setTags((prev) =>
        draft.id == null ? [...prev, saved] : prev.map((row) => (row.id === saved.id ? saved : row)),
      );
      setDraft(null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function chooseDefault(tagId: number | null) {
    setFallback(tagId);
    setError(null);
    const res = await fetch("/api/spend-tags/default", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tagId }),
    }).catch(() => null);
    if (!res?.ok) {
      setFallback(fallback);
      setError(t("saveFailed"));
      return;
    }
    router.refresh();
  }

  async function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= tags.length) return;
    const next = [...tags];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setTags(next);
    setError(null);
    const res = await fetch("/api/spend-tags", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: next.map((row) => row.id) }),
    });
    if (!res.ok) {
      setTags(tags);
      setError(t("saveFailed"));
      return;
    }
    const updated: SpendTag[] = await res.json();
    setTags(updated);
    router.refresh();
  }

  async function remove(tag: SpendTag) {
    const ok = await confirm({
      title: t("deleteTitle", { name: tag.name }),
      body: t("deleteBody"),
      confirmLabel: t("deleteConfirm"),
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    const res = await fetch("/api/spend-tags", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: tag.id }),
    });
    if (!res.ok) {
      setError(t("saveFailed"));
      return;
    }
    setTags((prev) => prev.filter((row) => row.id !== tag.id));
    router.refresh();
  }

  return (
    <>
      <PanelHeader
        title={tPanels("spendTags.title")}
        action={
          <button type="button" onClick={openNew} className={clearButtonVariants({ size: "sm" })}>
            <IconPlus aria-hidden />
            {t("add")}
          </button>
        }
      />

      <div className="flex flex-col gap-4 px-4 pt-1 pb-6 font-clear text-clear-ink">
        <p className="m-0 text-sm text-clear-ink-2">{t("hint")}</p>

        {error && !draft && (
          <p role="alert" className="m-0 rounded-clear-tile bg-clear-negative-fill/15 px-4 py-3 text-sm font-semibold text-clear-negative">
            {error}
          </p>
        )}

        {tags.length === 0 ? (
          <SettingsEmpty
            icon={<IconTags size={24} stroke={1.8} />}
            action={
              <button type="button" onClick={openNew} className={clearButtonVariants({ size: "sm" })}>
                <IconPlus aria-hidden />
                {t("add")}
              </button>
            }
          >
            <p className="m-0 font-bold text-clear-ink">{t("emptyTitle")}</p>
            <p className="m-0 mt-1 text-sm text-clear-ink-2">{t("emptyDescription")}</p>
          </SettingsEmpty>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {tags.map((tag, index) => (
              <li
                key={tag.id}
                className="flex items-center gap-2 rounded-clear-tile bg-clear-tile px-3 py-2.5 sm:px-4"
              >
                <div className="min-w-0 flex-1">
                  <SpendTagChip name={tag.name} color={tag.color} className="h-7 max-w-full px-3 text-[13px]" />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                    aria-label={t("moveUp", { name: tag.name })}
                    className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 disabled:opacity-30")}
                  >
                    <IconArrowUp size={16} stroke={2} aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={index === tags.length - 1}
                    onClick={() => move(index, 1)}
                    aria-label={t("moveDown", { name: tag.name })}
                    className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 disabled:opacity-30")}
                  >
                    <IconArrowDown size={16} stroke={2} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEdit(tag)}
                    aria-label={t("edit", { name: tag.name })}
                    className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9")}
                  >
                    <IconPencil size={16} stroke={2} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(tag)}
                    aria-label={t("delete", { name: tag.name })}
                    className={cn(clearButtonVariants({ variant: "ghost", size: "icon" }), "size-9 text-clear-negative hover:text-clear-negative")}
                  >
                    <IconTrash size={16} stroke={2} aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {tags.length > 0 && (
          <div className="flex flex-col gap-2 rounded-clear-tile border border-clear-line px-4 py-3">
            <span className="text-[15px] font-bold">{t("defaultTitle")}</span>
            <span className="text-[13px] text-clear-muted">{t("defaultHint")}</span>
            <SpendTagPicker tags={tags} value={fallback} onChange={(id) => void chooseDefault(id)} label={t("defaultTitle")} noneLabel={t("defaultNone")} />
          </div>
        )}
      </div>

      <Dialog open={draft != null} onOpenChange={(o) => { if (!o) setDraft(null); }}>
        <DialogContent
          hideHeaderRow
          title={draft?.id == null ? t("newTitle") : t("editTitle")}
          className="gap-5 pt-7 font-clear text-clear-ink"
          footer={
            <ClearDialogFooter>
              <button type="button" onClick={() => setDraft(null)} disabled={saving} className={clearButtonVariants({ variant: "secondary" })}>
                {t("cancel")}
              </button>
              <button type="button" onClick={saveDraft} disabled={saving || !draft?.name.trim()} className={clearButtonVariants()}>
                {saving ? t("saving") : t("save")}
              </button>
            </ClearDialogFooter>
          }
        >
          <ClearDialogHeader
            title={draft?.id == null ? t("newTitle") : t("editTitle")}
            onClose={() => setDraft(null)}
            closeLabel={t("close")}
          />

          {draft && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void saveDraft();
              }}
            >
              <ClearField label={t("nameLabel")} htmlFor="spend-tag-name">
                <ClearInput
                  id="spend-tag-name"
                  autoFocus
                  maxLength={48}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder={t("namePlaceholder")}
                />
              </ClearField>

              <div className="flex flex-col gap-2">
                <span className="px-1 text-[13px] font-bold text-clear-ink-2">{t("colorLabel")}</span>
                <div className="flex flex-wrap gap-2">
                  {SPEND_TAG_COLOR_PRESETS.map((hex) => {
                    const active = draft.color.toLowerCase() === hex.toLowerCase();
                    return (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setDraft({ ...draft, color: hex })}
                        aria-label={hex}
                        aria-pressed={active}
                        className={cn(
                          "inline-flex size-10 cursor-pointer items-center justify-center rounded-full transition-transform",
                          active ? "scale-105 ring-2 ring-clear-ink ring-offset-2 ring-offset-clear-card" : "hover:scale-105",
                        )}
                        style={{ backgroundColor: hex }}
                      >
                        {active && <IconCheck className="size-5 text-white" stroke={2.6} aria-hidden />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-clear-row bg-clear-tile px-3.5 py-2.5">
                <span className="text-[13px] text-clear-ink-2">{t("preview")}</span>
                <SpendTagChip name={draft.name.trim() || t("namePlaceholder")} color={draft.color} />
              </div>

              {error && (
                <p role="alert" className="m-0 text-sm font-semibold text-clear-negative">
                  {error}
                </p>
              )}
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
