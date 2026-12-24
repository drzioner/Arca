import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { change } from "@/app/reports/overview-cards";

const root = path.resolve(import.meta.dirname, "../../src");
const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));

describe("fitted money figures", () => {
  it("has a container that takes the width it is given", () => {
    const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
    expect(css).toMatch(/@utility fit-container \{[^}]*width: 100%;/);
  });

  it("never puts the container on an inline element", () => {
    const inline = sources.filter((file) => /<(span|p)\s[^>]*fit-container|fit-container[^"]*\binline/.test(readFileSync(path.join(root, file), "utf8")));
    expect(inline).toEqual([]);
  });
});

describe("a change against the previous period", () => {
  it("is left out when the previous period had almost nothing", () => {
    expect(change(10_453_000, 138_408)).toBeNull();
    expect(change(150, 100)).toEqual({ pct: 50, up: true });
  });
});
