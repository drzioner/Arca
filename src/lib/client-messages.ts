import { isPublicPath } from "@/lib/public-paths";

/** What the root layout itself can show on any page, and the error and 404 pages. */
const LAYOUT = ["appLock", "budgetFeedback", "confirmDialog", "onboarding", "outbox", "statusPages"];

/** Sign-in and the offline page. */
export const SIGN_IN_NAMESPACES = [...LAYOUT, "auth"];

/** The onboarding wizard, with the account, budget and icon dialogs its steps open. */
export const WIZARD_NAMESPACES = [
  ...SIGN_IN_NAMESPACES,
  "accountForms",
  "avatarCrop",
  "budget",
  "cardCost",
  "datePicker",
  "iconPicker",
  "importMapping",
  "newAccounts",
  "plan",
  "tips",
];

/** Who the page is for. The sign-in page sends people on inside the browser, and the root
 *  layout with its messages then stays, so where they can end up decides what they get. */
export type Visitor =
  /** Signed in and done with onboarding: any page. */
  | "member"
  /** Can reach the wizard: mid-way through it, the first user, or sign-up is open. */
  | "joining"
  | "visitor";

/**
 * The messages the browser gets with a page. Everything together is over 200 KB, so the
 * public pages only get what they use; tests/lib/client-messages.test.ts fails when one
 * of them starts using a namespace that is not listed above.
 */
export function clientMessages<T extends object>(messages: T, pathname: string, visitor: Visitor): Partial<T> {
  if (visitor === "member" || !isPublicPath(pathname)) return messages;
  const wizard = visitor === "joining" || pathname.startsWith("/register");
  const wanted = new Set(wizard ? WIZARD_NAMESPACES : SIGN_IN_NAMESPACES);
  return Object.fromEntries(Object.entries(messages).filter(([namespace]) => wanted.has(namespace))) as Partial<T>;
}
