// The recurring form's translation keys (src/components/settings/recurring/*.tsx):
// every key the form asks for must exist in the messages, in every language. A missing
// key shows its raw path on screen (next-intl throws for a key it cannot find).

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const COMPONENTS = [
  "src/components/settings/recurring/recurring-client.tsx",
  "src/components/settings/recurring/recurring-detail-dialog.tsx",
];

/** The namespaces a file's translators come from: `const t = useTranslations("ns")`. */
function namespacesOf(file: string): Map<string, string> {
  const text = fs.readFileSync(path.join(file), "utf8");
  const map = new Map<string, string>();
  for (const [, variable, namespace] of text.matchAll(/const\s+(\w+)\s*=\s*useTranslations\(["']([^"']+)["']\)/g)) {
    map.set(variable, namespace);
  }
  return map;
}

/** The keys one translator asks for in a file, static ones and template-literal prefixes. */
function keysOf(text: string, variable: string): string[] {
  const keys: string[] = [];
  for (const [, key] of text.matchAll(new RegExp(`[^\\w.]${variable}\\(\\s*["']([^"']+)["']`, "g"))) keys.push(key);
  // A template literal ("fundingModes.${m}") only names the prefix statically: the
  // prefix must be an object the dynamic key reads from.
  for (const [, prefix] of text.matchAll(new RegExp(`[^\\w.]${variable}\\(\\s*\`([^\`$]+)\\$\\{`, "g"))) {
    keys.push(prefix.replace(/\.$/, ""));
  }
  return keys;
}

function hasKey(node: unknown, key: string): boolean {
  for (const part of key.split(".")) {
    if (node == null || typeof node !== "object" || !(part in (node as Record<string, unknown>))) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return true;
}

const read = (locale: string) => JSON.parse(fs.readFileSync(path.join("messages", `${locale}.json`), "utf8")) as unknown;

describe("the recurring form's keys", () => {
  it("the files use the namespaces the test knows", () => {
    for (const file of COMPONENTS) {
      const namespaces = [...namespacesOf(file).values()];
      expect(namespaces.length, file).toBeGreaterThan(0);
    }
  });

  for (const locale of ["en", "es", "nl"]) {
    it(`every key the recurring files ask for exists in ${locale}`, () => {
      const messages = read(locale);
      const missing: string[] = [];
      for (const file of COMPONENTS) {
        const text = fs.readFileSync(path.join(file), "utf8");
        for (const [variable, namespace] of namespacesOf(file)) {
          for (const key of keysOf(text, variable)) {
            if (!hasKey(messages, `${namespace}.${key}`)) missing.push(`${namespace}.${key} (${path.basename(file)})`);
          }
        }
      }
      expect(missing, `${locale}: ${missing.join(", ")}`).toEqual([]);
    });
  }

  it("knows the fundingMode label the income editor shows", () => {
    for (const locale of ["en", "es", "nl"]) {
      const messages = read(locale) as Record<string, unknown>;
      expect(hasKey(messages, "recurringForm.fundingMode"), locale).toBe(true);
      expect(hasKey(messages, "recurringForm.fundingModes.automatic"), locale).toBe(true);
    }
  });
});
