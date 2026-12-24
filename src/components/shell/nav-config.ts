import {
  IconChartBar,
  IconCompass,
  IconCreditCard,
  IconHome,
  IconListDetails,
  IconTarget,
  IconWallet,
} from "@tabler/icons-react";
import { isPublicPath } from "@/lib/public-paths";

// The information architecture, shared by the phone tab bar and the desktop top bar
// so both always agree on what is active:
//
//   Home      /
//   Activity  /transactions (and everything under it)
//   Plan      a hub over /budget, /debts and /goals (segmented switch on each)
//   Insights  /reports, with its Overview · Trends · Net worth · Forecast · Health tabs
//
// Labels are translation keys in the `nav` namespace.

export type NavKey = "home" | "activity" | "plan" | "insights";
export type PlanKey = "budget" | "debts" | "goals";

type IconComponent = React.ComponentType<{ size?: number; stroke?: number; className?: string }>;

export interface NavItem {
  key: NavKey;
  href: string;
  Icon: IconComponent;
}

export const NAV_ITEMS: NavItem[] = [
  { key: "home", href: "/", Icon: IconHome },
  { key: "activity", href: "/transactions", Icon: IconListDetails },
  // Plan opens on Budget; the segmented switch on each Plan page moves between the three.
  { key: "plan", href: "/budget", Icon: IconCompass },
  { key: "insights", href: "/reports", Icon: IconChartBar },
];

export interface PlanItem {
  key: PlanKey;
  href: string;
  Icon: IconComponent;
}

export const PLAN_ITEMS: PlanItem[] = [
  { key: "budget", href: "/budget", Icon: IconWallet },
  { key: "debts", href: "/debts", Icon: IconCreditCard },
  { key: "goals", href: "/goals", Icon: IconTarget },
];

/** Destinations outside the four tabs. Desktop: sidebar rows under the nav. Phones:
 *  shortcuts in the global search overlay (the bell in Home's header also reaches
 *  notifications). One list here so the overlay, the sidebar and
 *  tests/lib/mobile-nav.test.ts always agree on where a phone reaches them. */
export const SECONDARY_DESTINATIONS = [
  { key: "payroll", href: "/payslips" },
  { key: "import", href: "/settings?panel=import" },
  { key: "notifications", href: "/notifications" },
  { key: "settings", href: "/settings" },
  { key: "monthClose", href: "/month-close" },
] as const;

export type SecondaryKey = (typeof SECONDARY_DESTINATIONS)[number]["key"];

/** The search overlay's shortcut rows, before typing anything (the overlay adds the
 *  icons and the "Ir a …" labels from translations). On a phone this list is the way
 *  to every destination that is not in the tab bar, so it must cover all of them. */
export const PHONE_SHORTCUTS = [
  { key: "addTransaction" as const, href: "/transactions/add" },
  SECONDARY_DESTINATIONS[1], // import
  SECONDARY_DESTINATIONS[0], // payroll
  SECONDARY_DESTINATIONS[4], // month close
  { key: "budget" as const, href: "/budget" },
  { key: "insights" as const, href: "/reports" },
  SECONDARY_DESTINATIONS[3], // settings
  SECONDARY_DESTINATIONS[2], // notifications
] as const;

export type PhoneShortcutKey = (typeof PHONE_SHORTCUTS)[number]["key"];

function under(pathname: string, base: string) {
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** Which Plan page the path belongs to, or null outside the Plan hub. */
export function activePlanKey(pathname: string): PlanKey | null {
  return PLAN_ITEMS.find((p) => under(pathname, p.href))?.key ?? null;
}

/** Which top-level destination the path belongs to, or null (settings, import, …). */
export function activeNavKey(pathname: string): NavKey | null {
  if (pathname === "/") return "home";
  if (under(pathname, "/transactions")) return "activity";
  if (activePlanKey(pathname)) return "plan";
  // The standalone Trends / Net worth / Forecast routes are Insights tabs too.
  if (["/reports", "/trends", "/net-worth", "/forecast"].some((base) => under(pathname, base))) return "insights";
  return null;
}

/** Routes that render without any app chrome: the public ones, 404s under them included.
 *  They must be the same as in lib/client-messages.ts, which leaves the shell's texts out. */
export function isChromeless(pathname: string) {
  return isPublicPath(pathname);
}
