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
