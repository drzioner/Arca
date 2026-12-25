import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("scheduleNotificationChecks", () => {
  it("debounces bursts into a single run and unrefs the timer", async () => {
    vi.useFakeTimers();
    const unrefSpy = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      const handle = realSetTimeout(fn, ms);
      return Object.assign(handle, {
        unref: () => {
          unrefSpy();
          return handle;
        },
      });
    }) as typeof setTimeout);

    const notifications = await import("@/lib/notifications");
    const anomalies = await import("@/lib/anomalies");
    const gatherSpy = vi.spyOn(anomalies, "getActiveAnomalies").mockRejectedValue(new Error("stop early"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    notifications.scheduleNotificationChecks(100);
    notifications.scheduleNotificationChecks(100);
    notifications.scheduleNotificationChecks(100);

    expect(unrefSpy).toHaveBeenCalledTimes(3);
    expect(gatherSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(120);
    expect(gatherSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it("flushes after maxWaitMs even under a continuous burst", async () => {
    vi.useFakeTimers();
    const notifications = await import("@/lib/notifications");
    const anomalies = await import("@/lib/anomalies");
    const gatherSpy = vi.spyOn(anomalies, "getActiveAnomalies").mockRejectedValue(new Error("stop early"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    notifications.scheduleNotificationChecks(100, 250);
    await vi.advanceTimersByTimeAsync(80);
    notifications.scheduleNotificationChecks(100, 250);
    await vi.advanceTimersByTimeAsync(80);
    notifications.scheduleNotificationChecks(100, 250);
    await vi.advanceTimersByTimeAsync(80);
    notifications.scheduleNotificationChecks(100, 250);
    expect(gatherSpy).not.toHaveBeenCalled();

    // Reaches maxWaitMs (250ms total elapsed) even though debounce keeps resetting.
    await vi.advanceTimersByTimeAsync(20);
    expect(gatherSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });
});
