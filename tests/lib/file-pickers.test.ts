import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../src");
const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));

describe("file pickers", () => {
  // `input.files` is a live list: resetting the input's value empties it, so holding the
  // list (instead of one File or an Array copy) makes a multi-file pick do nothing at all.
  it("never keeps the live FileList of an input", () => {
    const live = sources.filter((file) => /=\s*(e|event)\.(target|currentTarget)\.files\s*;/.test(readFileSync(path.join(root, file), "utf8")));
    expect(live).toEqual([]);
  });
});
