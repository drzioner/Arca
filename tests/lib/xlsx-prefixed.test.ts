import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSavingsStatementFromXlsx } from "@/lib/savings-statement";

const read = (name: string) => parseSavingsStatementFromXlsx(new Uint8Array(fs.readFileSync(`tests/fixtures/${name}`)));

describe("a workbook with prefixed element names", () => {
  it("reads the same statement as the unprefixed one", () => {
    const plain = read("bancolombia-savings.xlsx");
    expect(plain).not.toBeNull();
    expect(read("bancolombia-savings-prefixed.xlsx")).toEqual(plain);
  });
});
