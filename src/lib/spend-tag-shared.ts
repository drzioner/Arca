// Client-safe types and colour helpers for "For" spend tags (no database imports).

export type SpendTagLite = {
  id: number;
  name: string;
  color: string | null;
  position: number;
};

/** Palette shown when creating or editing a spend tag (Clear-compatible hues). */
export const SPEND_TAG_COLOR_PRESETS = [
  "#0d9488", // mint / teal
  "#e05a47", // peach / coral
  "#3b82f6", // sky / blue
  "#8b5cf6", // lilac / violet
  "#d97706", // butter / amber
  "#db2777", // rose / pink
  "#64748b", // stone / slate
] as const;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function normalizeSpendTagColor(color: unknown): string | null {
  if (color == null || color === "") return null;
  if (typeof color !== "string") return null;
  const trimmed = color.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** True only for real expenses (never income, reimbursements or internal transfers). */
export function isTaggableExpense(row: {
  direction: string;
  isReimbursement?: boolean | number | null;
  isInternalTransfer?: boolean | number | null;
}): boolean {
  return row.direction === "expense" && !row.isReimbursement && !row.isInternalTransfer;
}

/**
 * Matches a transaction row against optional "For" tag and category filters.
 * When both are active on a split transaction, the SAME split part must satisfy
 * both filters (inheriting the parent tag when the split has none).
 */
export function matchesForAndCategory(
  row: {
    direction: string;
    isReimbursement?: boolean | number | null;
    isInternalTransfer?: boolean | number | null;
    categoryId: number | null;
    spendTagId?: number | null;
    splits: ReadonlyArray<{ categoryId: number | null; spendTagId?: number | null }>;
  },
  filter: {
    forTagIds: ReadonlySet<number>;
    wantsUntaggedFor: boolean;
    categoryNone: boolean;
    categoryIds: ReadonlySet<number> | null;
  },
): boolean {
  const hasFor = filter.forTagIds.size > 0 || filter.wantsUntaggedFor;
  const tagMatches = (id: number | null) =>
    !hasFor || (id == null ? filter.wantsUntaggedFor : filter.forTagIds.has(id));
  const catMatches = (id: number | null) => {
    if (filter.categoryNone) return id == null;
    if (filter.categoryIds) return id != null && filter.categoryIds.has(id);
    return true;
  };

  if (hasFor) {
    if (!isTaggableExpense(row)) return false;
    if (row.splits.length > 0) {
      return row.splits.some(
        (split) =>
          tagMatches(split.spendTagId ?? row.spendTagId ?? null) &&
          catMatches(split.categoryId ?? null),
      );
    }
    return tagMatches(row.spendTagId ?? null) && catMatches(row.categoryId ?? null);
  }

  if (filter.categoryNone) return !row.isInternalTransfer && row.splits.length === 0 && row.categoryId == null;
  if (filter.categoryIds) {
    return row.splits.length > 0
      ? row.splits.some((split) => split.categoryId != null && filter.categoryIds!.has(split.categoryId))
      : row.categoryId != null && filter.categoryIds.has(row.categoryId);
  }
  return true;
}

export interface GroupedBarMetrics {
  svgWidth: number;
  plotWidth: number;
  col: number;
  barWidth: number;
  gap: number;
  groupWidth: number;
}

/**
 * Computes bar widths and SVG width for grouped monthly bars so bars never overlap
 * (even for 12 months with multiple series on a 360px phone). When the container is
 * narrower than the minimum readable width, `svgWidth` exceeds `containerWidth` so
 * the chart scrolls horizontally inside its card.
 */
export function computeGroupedBarMetrics(params: {
  containerWidth: number;
  padLeft: number;
  padRight: number;
  monthCount: number;
  seriesCount: number;
  minBarWidth?: number;
  barGap?: number;
  minMonthGap?: number;
}): GroupedBarMetrics {
  const n = Math.max(0, params.monthCount);
  const sCount = Math.max(1, params.seriesCount);
  const gap = params.barGap ?? 2;
  const minBarWidth = params.minBarWidth ?? 5;
  const minMonthGap = params.minMonthGap ?? 6;
  const minGroupWidth = sCount * minBarWidth + (sCount - 1) * gap;
  const minCol = minGroupWidth + minMonthGap;
  const minPlotWidth = n * minCol;
  const rawPlotWidth = Math.max(0, params.containerWidth - params.padLeft - params.padRight);
  const plotWidth = Math.max(rawPlotWidth, minPlotWidth);
  const svgWidth = plotWidth + params.padLeft + params.padRight;
  const col = n > 0 ? plotWidth / n : 0;
  const groupSpan = Math.min(Math.max(minGroupWidth, col * 0.78), col - minMonthGap, sCount * 20 + (sCount - 1) * gap);
  const barWidth = Math.max(minBarWidth, Math.min(18, (groupSpan - (sCount - 1) * gap) / sCount));
  const groupWidth = sCount * barWidth + (sCount - 1) * gap;
  return { svgWidth, plotWidth, col, barWidth, gap, groupWidth };
}
