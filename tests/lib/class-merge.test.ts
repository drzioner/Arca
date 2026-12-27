import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";

describe("cn with the app's own tokens", () => {
  it("lets a caller's radius replace the component's", () => {
    expect(cn("rounded-full px-2", "rounded-clear-tile")).toBe("px-2 rounded-clear-tile");
    expect(cn("rounded-clear-card", "rounded-full")).toBe("rounded-full");
  });

  it("lets a caller's shadow replace the component's", () => {
    expect(cn("shadow-clear-dialog", "shadow-none")).toBe("shadow-none");
    expect(cn("shadow-lg", "shadow-clear-float")).toBe("shadow-clear-float");
  });
});
