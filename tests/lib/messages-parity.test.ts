import fs from "node:fs";
import path from "node:path";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

// messages/en.json, messages/nl.json and messages/es.json must hold the same keys: a key
// missing in one language shows its raw path on screen.
function leaves(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, prefix ? `${prefix}.${key}` : key));
}

const read = (locale: string) => JSON.parse(fs.readFileSync(path.join("messages", `${locale}.json`), "utf8")) as Record<string, unknown>;

describe("translations", () => {
  it("have the same keys in English, Dutch and Spanish", () => {
    const en = new Set(leaves(read("en")));
    for (const locale of ["nl", "es"]) {
      const other = new Set(leaves(read(locale)));
      expect([...en].filter((key) => !other.has(key)), locale).toEqual([]);
      expect([...other].filter((key) => !en.has(key)), locale).toEqual([]);
    }
  });

  it.each(["en", "nl", "es"] as const)("parse every message as valid ICU in %s", (locale) => {
    const messages = read(locale);
    const errors: string[] = [];
    let currentKey = "";
    const t = createTranslator({
      locale,
      messages,
      onError(error) {
        if (error.code === "INVALID_MESSAGE") errors.push(`${currentKey}: ${error.message}`);
      },
      getMessageFallback({ key }) {
        return key;
      },
    });
    for (const key of leaves(messages)) {
      currentKey = key;
      // Passing an empty values object forces next-intl to compile simple placeholders
      // through IntlMessageFormat so invalid tokens like `{#}` outside plural fail.
      t(key as never, {} as never);
    }
    expect(errors, errors.join("\n")).toEqual([]);
  });
});
