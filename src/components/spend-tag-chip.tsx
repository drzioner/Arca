import { pastelToneForColor, TONE_FILL } from "@/components/clear/tones";
import { cn } from "@/lib/utils";

/**
 * Compact pastel pill for a "For" spend tag. Uses the Clear palette tones so light
 * and dark themes stay legible without hard-coded text colours.
 */
export function SpendTagChip({
  name,
  color,
  className,
}: {
  name: string;
  color?: string | null;
  className?: string;
}) {
  const tone = pastelToneForColor(color) ?? "stone";
  return (
    <span
      className={cn(
        "inline-flex h-[24px] max-w-[140px] items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-bold",
        TONE_FILL[tone],
        className,
      )}
    >
      <span
        aria-hidden
        className="size-[7px] shrink-0 rounded-full"
        style={color ? { backgroundColor: color } : undefined}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}
