import { cn } from "@/lib/utils";

/**
 * The loading fallback for every main segment (each tab's loading.tsx). It reserves
 * the page's own chrome — heading row, one hero card, the card grid — so the page
 * does not jump when the real content replaces it, and it stays in the Clear
 * palette in both themes. Deliberately a server component: it renders inside the
 * prefetched shell before any page data exists.
 */
export function PageSkeleton({ className }: { className?: string }) {
  const tile = "h-4 w-24 rounded-full bg-clear-line";
  const block = "animate-pulse rounded-clear-card bg-clear-tile";
  return (
    <div
      aria-hidden
      className={cn("flex flex-col gap-5 px-4 pt-[calc(var(--sat)+16px)] pb-[calc(6rem+var(--sab))] font-clear text-clear-ink lg:gap-7 lg:px-8 lg:pt-7 lg:pb-12", className)}
    >
      {/* Heading row */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <span className="h-7 w-40 rounded-lg bg-clear-line lg:h-10 lg:w-64" />
          <span className="h-4 w-56 rounded-full bg-clear-tile" />
        </div>
        <span className="h-9 w-24 rounded-full bg-clear-tile" />
      </div>
      {/* The one hero card */}
      <div className={cn(block, "flex min-h-36 flex-col justify-center gap-3 bg-clear-hero p-5")}>
        <span className="h-3.5 w-32 rounded-full bg-clear-hero-ink/15" />
        <span className="h-8 w-48 rounded-lg bg-clear-hero-ink/15" />
        <span className="h-3 w-64 max-w-full rounded-full bg-clear-hero-ink/10" />
      </div>
      {/* The card grid: two cards, one wide */}
      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <div className={cn(block, "min-h-48 p-5")}>
          <span className={tile} />
          <span className="mt-4 block h-20 rounded-clear-row bg-clear-line/50" />
        </div>
        <div className={cn(block, "min-h-48 p-5")}>
          <span className={tile} />
          <span className="mt-4 block h-20 rounded-clear-row bg-clear-line/50" />
        </div>
      </div>
    </div>
  );
}
