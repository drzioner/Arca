// Runs once when a Next.js server starts. On the Node.js runtime only (both need the
// filesystem / database): backs the database up before the first start on a new
// version (src/lib/backups.ts), moves any uploads still under public/ into the data
// dir (see src/lib/data-dir.ts), starts the daily bank sync (src/lib/bank-scheduler.ts) and
// the hourly notification checks (src/lib/notifications.ts), and keeps Colombia's usury
// rate up to date for households in pesos (src/lib/rate-reference-store.ts).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { backupOnVersionChange } = await import("./lib/backups");
    const { APP_VERSION } = await import("./lib/app-version");
    try {
      const result = await backupOnVersionChange();
      if (result === "created") console.log(`Arca ${APP_VERSION}: backed up the database before updating it (see the backups folder next to it).`);
    } catch (err) {
      console.error("Arca: could not back up the database before starting:", err);
    }
    const { migrateLegacyUploads } = await import("./lib/data-dir");
    migrateLegacyUploads();
    const { applyFirstRunDefaults } = await import("./lib/first-run-defaults");
    try {
      await applyFirstRunDefaults();
    } catch (err) {
      console.error("Arca: could not apply the first-run defaults:", err);
    }
    const { applyRecurringPatterns } = await import("./lib/recurring-bank-patterns");
    try {
      const count = await applyRecurringPatterns(process.env.ARCA_RECURRING_PATTERNS);
      if (count > 0) console.log(`Arca: filled the match pattern of ${count} recurring items.`);
    } catch (err) {
      console.error("Arca: could not apply the recurring patterns:", err);
    }
    const { autoTagExistingOnce } = await import("./lib/debt-auto-tag");
    try {
      const count = await autoTagExistingOnce();
      if (count > 0) console.log(`Arca: linked ${count} movements to the debt they pay.`);
    } catch (err) {
      console.error("Arca: could not link the movements to their debts:", err);
    }
    const { startBankScheduler } = await import("./lib/bank-scheduler");
    startBankScheduler();
    const { startNotificationScheduler } = await import("./lib/notifications");
    startNotificationScheduler();
    const { startRateReferenceScheduler } = await import("./lib/rate-reference-store");
    startRateReferenceScheduler();
  }
}
