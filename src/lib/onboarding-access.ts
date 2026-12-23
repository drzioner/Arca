import type { User } from "@/db/schema";

/**
 * A member who joined by invite: either the visitor still carries an invite token, or
 * they already created their account and are a signed-in non-admin. The household admin
 * (the first user, or an open-signup account) walks the full wizard instead.
 */
export function isInvited(
  inviteToken: string | null | undefined,
  user: Pick<User, "isAdmin"> | null | undefined,
): boolean {
  return Boolean(inviteToken) || Boolean(user && !user.isAdmin);
}

/**
 * Non-admin accounts still in the wizard belong to an invited member setting up their own
 * account; household settings and the global app lock stay closed until they finish.
 */
export function onboardingInvitee(user: Pick<User, "isAdmin" | "onboardingComplete">): boolean {
  return user.isAdmin === false && user.onboardingComplete === false;
}
