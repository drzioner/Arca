"use client";

import { SpendTagChip } from "@/components/spend-tag-chip";
import type { SpendTagLite } from "@/lib/spend-tag-shared";
import { cn } from "@/lib/utils";

/** A row of "For" tag chips with a "none" choice; texts come translated. */
export function SpendTagPicker({
  tags,
  value,
  onChange,
  label,
  noneLabel,
  disabled,
}: {
  tags: SpendTagLite[];
  value: number | null;
  onChange: (tagId: number | null) => void;
  label: string;
  noneLabel: string;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      <button
        type="button"
        aria-pressed={value == null}
        disabled={disabled}
        onClick={() => onChange(null)}
        className={cn(
          "inline-flex h-9 cursor-pointer items-center rounded-full px-3.5 text-[13px] font-bold transition-colors",
          value == null ? "bg-clear-primary text-clear-primary-ink" : "bg-clear-tile text-clear-ink-2 hover:bg-clear-line",
        )}
      >
        {noneLabel}
      </button>
      {tags.map((tag) => (
        <button
          key={tag.id}
          type="button"
          aria-pressed={value === tag.id}
          disabled={disabled}
          onClick={() => onChange(tag.id)}
          className={cn(
            "inline-flex h-9 cursor-pointer items-center rounded-full transition-opacity",
            value === tag.id ? "ring-2 ring-clear-ink ring-offset-1 ring-offset-clear-card" : "opacity-80 hover:opacity-100",
          )}
        >
          <SpendTagChip name={tag.name} color={tag.color} className="h-9 px-3.5 text-[13px]" />
        </button>
      ))}
    </div>
  );
}
