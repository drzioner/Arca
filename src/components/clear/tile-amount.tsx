import { Amount } from "@/components/clear/amount";
import { cn } from "@/lib/utils";

/**
 * A tile figure with two renderings: on phones the tile is a half or a third of a
 * card, so the exact figure goes compact ("$9,4 M", formatCompactEur) instead of
 * being clipped mid-number; from lg up the tile is wide enough for the exact
 * value, so it stays exact (whole, no cents — tile figures round).
 */
export function TileAmount({
  value,
  sign = "auto",
  compact = 11,
  estimated = false,
  className,
  phoneClassName = "text-[17px]",
  desktopClassName = "text-xl",
}: {
  value: number;
  sign?: "auto" | "always" | "none";
  /** Room, in full-size characters, the phone figure has before it goes compact. */
  compact?: number;
  estimated?: boolean;
  className?: string;
  phoneClassName?: string;
  desktopClassName?: string;
}) {
  return (
    <>
      <Amount value={value} sign={sign} whole estimated={estimated} compact={compact} fit className={cn(phoneClassName, "lg:hidden", className)} />
      <Amount value={value} sign={sign} whole splitCents={false} estimated={estimated} compact={compact} fit className={cn(desktopClassName, "hidden lg:inline", className)} />
    </>
  );
}
