/**
 * Marks the signed-in user's onboarding complete. Returns false when the request fails
 * or answers with a non-ok status, so the wizard can stay on the finish step and show
 * the generic error instead of starting the transition into a looping redirect.
 */
export async function finishOnboarding(): Promise<boolean> {
  try {
    const res = await fetch("/api/onboarding/finish", { method: "POST" });
    return res.ok;
  } catch {
    return false;
  }
}
