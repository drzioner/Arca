import { currencySymbol, formatCompactEur, formatEur, formatEurWhole } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * A money figure in the Clear style: sign first ("−€46,00", "+€39,99"), heavy and
 * tabular, with the cents part at half size and muted ("€973,25" → "€973" + ",25").
 * `sign="auto"` shows only a minus; "always" also shows the plus for income.
 * `whole` rounds to whole euros, for figures in tight tiles.
 * `compact` sets the room, in full-size characters, the caller has: while the exact
 * figure fits it is shown as always; beyond that it switches to the short form
 * ("$10,5 M", formatCompactEur) instead of being clipped mid-number.
 * `estimated` puts "≈" in front: a variable bill nobody has paid yet.
 * The size comes from the caller's text-* class; the cents scale with it.
 * In privacy mode CSS swaps the figure for fixed dots ("€•••,••", see clear/money.tsx).
 */
export function Amount({
  value,
  sign = "auto",
  splitCents = true,
  whole = false,
  compact,
  fit = false,
  estimated = false,
  className,
  centsClassName,
}: {
  value: number;
  sign?: "auto" | "always" | "none";
  splitCents?: boolean;
  whole?: boolean;
  /** Room, in full-size characters, before the figure goes compact. */
  compact?: number;
  /** Scale the figure down (never up) to the width of the nearest `.fit-container`
   *  ancestor, so a long COP figure shrinks instead of being clipped. Pure CSS via
   *  container-query units: the caller wraps the amount in a `.fit-container` block
   *  (a stretched grid/flex child whose width does not depend on the figure). */
  fit?: boolean;
  estimated?: boolean;
  className?: string;
  centsClassName?: string;
}) {
  const formatted = whole ? formatEurWhole(Math.abs(value)) : formatEur(Math.abs(value));
  const prefix = `${estimated ? "≈" : ""}${sign === "none" ? "" : value < 0 ? "−" : sign === "always" && value > 0 ? "+" : ""}`;
  const comma = formatted.lastIndexOf(",");
  let main = splitCents && comma !== -1 ? formatted.slice(0, comma) : formatted;
  let cents = splitCents && comma !== -1 ? formatted.slice(comma) : "";
  // The exact figure first; the compact form only when it would not fit. The cents
  // count as half width (they render at 0.5em), the sign and symbol as full.
  let length = prefix.length + main.length + (cents ? cents.length / 2 : 0);
  if (compact != null && length > compact) {
    main = formatCompactEur(Math.abs(value));
    cents = "";
    // The box is sized for what is shown, not for the long form it replaced.
    length = prefix.length + main.length;
  }
  const centsClass = cn("text-[0.5em] opacity-60", centsClassName);
  // 0.55em per character is the real width of Plus Jakarta's tabular digits at 800;
  // a figure that fits stays at the caller's size, a longer one scales to the box.
  const fitStyle = fit ? { fontSize: `min(1em, calc(100cqw / ${Math.ceil(length * 10) / 10} / 0.62))` } : undefined;

  return (
    <span className={cn("clear-amount money-swap whitespace-nowrap", className)}>
      <span className="money-real" style={fitStyle}>
        {prefix}
        {main}
        {cents && <span className={centsClass}>{cents}</span>}
      </span>
      <span className="money-mask" style={fitStyle}>
        {prefix}
        {currencySymbol()}•••
        {(cents || (comma !== -1 && splitCents)) && <span className={centsClass}>{cents || ",••"}</span>}
      </span>
    </span>
  );
}
