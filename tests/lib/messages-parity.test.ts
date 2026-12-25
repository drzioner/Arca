import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// messages/en.json, messages/nl.json and messages/es.json must hold the same keys: a key
// missing in one language shows its raw path on screen.
function leaves(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
}

const read = (locale: string) => JSON.parse(fs.readFileSync(path.join("messages", `${locale}.json`), "utf8")) as unknown;

describe("translations", () => {
  it("have the same keys in English, Dutch and Spanish", () => {
    const en = new Set(leaves(read("en")));
    for (const locale of ["nl", "es"]) {
      const other = new Set(leaves(read(locale)));
      expect([...en].filter((key) => !other.has(key)), locale).toEqual([]);
      expect([...other].filter((key) => !en.has(key)), locale).toEqual([]);
    }
  });
});
