import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/safe-redirect";

describe("safeNextPath", () => {
  it.each(["/", "/budget", "/settings?panel=import", "/transactions?from=2026-01-01&to=2026-01-31#top", "/debts/3/edit", "/a%2F%2Fb"])(
    "keeps the path %s",
    (path) => expect(safeNextPath(path)).toBe(path),
  );

  it.each([
    "https://evil.test/",
    "HTTPS:evil.test",
    "javascript:alert(1)",
    "data:text/html,x",
    "//evil.test",
    "///evil.test",
    "/\\evil.test",
    "\\\\evil.test",
    "/\t/evil.test",
    "/\n/evil.test",
    "\t//evil.test",
    " //evil.test",
    "/budget\r\nSet-Cookie: a=b",
    "/.//evil.test",
    "/x/..//evil.test",
    "budget",
    "?a=b",
    "",
  ])("sends %j to the home page", (value) => expect(safeNextPath(value)).toBe("/"));

  it.each([null, undefined, 3, {}, ["/budget"]])("sends a value that is no text (%j) to the home page", (value) => expect(safeNextPath(value)).toBe("/"));
});
