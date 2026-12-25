// The PWA manifest (src/app/manifest.ts): an installed phone app (iOS home screen)
// needs a standalone display and an apple touch icon.

import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

describe("PWA manifest", () => {
  it("is standalone and lists the apple touch icon", () => {
    const result = manifest();
    expect(result.display).toBe("standalone");
    expect(result.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/apple-icon", sizes: "180x180", type: "image/png" }),
      ]),
    );
  });
});
