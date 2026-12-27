import Link from "next/link";

import { cn } from "@/lib/utils";
import { MoneyText } from "@/components/clear/money";

/**
 * A Clear list row: icon tile, title + meta, and a trailing slot (amount, chip,
 * chevron). Renders a link with `href`, a button with `onClick`, else a plain div.
 * Rows sit inside a card; consecutive rows are separated by a hairline.
 */
export function ListRow({
  icon,
  title,
  meta,
  trailing,
  href,
  external = false,
  onClick,
  selected = false,
  wrapTitle = false,
  wrapMeta = false,
  className,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  trailing?: React.ReactNode;
  href?: string;
  /** With `href`: a page outside the app, opened in a new tab. */
  external?: boolean;
  onClick?: () => void;
  selected?: boolean;
  /** A title that is a name wraps instead of clipping on a narrow card. */
  wrapTitle?: boolean;
  /** A meta line that is a label (dates, periods) wraps instead of truncating. */
  wrapMeta?: boolean;
  className?: string;
}) {
  const body = (
    <>
      {icon}
      <span className="flex min-w-0 flex-[1_1_7rem] flex-col gap-0.5 text-left">
        <span className={cn("text-[15px] font-bold", wrapTitle ? "leading-snug whitespace-normal break-words" : "truncate")}>{title}</span>
        {meta && (
          <span className={cn("text-[13px] text-clear-muted", wrapMeta ? "leading-snug whitespace-normal break-words" : "truncate")}>
            <MoneyText>{meta}</MoneyText>
          </span>
        )}
      </span>
      {/* The amount drops to its own line before the name is squeezed to a sliver. */}
      {trailing && <span className="ml-auto flex max-w-full min-w-0 items-center justify-end gap-3">{trailing}</span>}
    </>
  );
  const cls = cn(
    "flex min-h-16 w-full flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 border-clear-ground px-2 font-clear text-clear-ink no-underline last:border-b-0",
    (href || onClick) && "cursor-pointer rounded-clear-row transition-colors hover:bg-clear-tile",
    selected && "rounded-clear-row bg-clear-tile",
    className,
  );

  if (href && external) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cls}>
        {body}
      </a>
    );
  }
  if (href) {
    return (
      <Link href={href} className={cls} aria-current={selected ? "true" : undefined}>
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls} aria-pressed={selected}>
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
}
