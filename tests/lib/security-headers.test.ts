import fs from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

describe("response headers", () => {
  it("sends the security headers on every path and no X-Powered-By", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    const rules = await nextConfig.headers!();
    const all = rules.find((rule) => rule.source === "/:path*");
    expect(Object.fromEntries(all!.headers.map(({ key, value }) => [key, value]))).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
    });
  });
  it("still tells OpenStreetMap where its tiles are shown", () => {
    expect(fs.readFileSync("src/components/transaction-map.tsx", "utf8")).toMatch(/tileLayer\([^)]*referrerPolicy: "strict-origin"/);
  });
});
