import { describe, expect, it } from "vitest";
import { matchRules } from "@/lib/apply-rules";
import { isOwnAccountTransfer } from "@/lib/internal-transfers";
import { parseMoneyInput } from "@/lib/money-input";

const rule = (namePattern: string, extra: Record<string, unknown> = {}) =>
  ({ namePattern, nameWildcard: true, nameWholeWord: false, categoryId: 7, direction: null, bankId: null, amount: null, amountMin: null, amountMax: null, ...extra }) as unknown as Parameters<typeof matchRules>[4][number];

const banks = [
  { accountNumber: "CUSTOM-1", displayName: "Bancolombia", matchNames: null },
  { accountNumber: "CUSTOM-2", displayName: "Nu", matchNames: null },
];

describe("rules ignore accents", () => {
  it("finds an accented shop with a plain pattern", () => {
    expect(matchRules("Éxito Caribe Plaza", 1, "expense", null, [rule("exito")], new Map())).toBe(7);
    expect(matchRules("Araña", 1, "expense", null, [rule("ara", { nameWildcard: false, nameWholeWord: true })], new Map())).toBeNull();
  });
});

describe("own-account transfers", () => {
  it("does not take the row's own account or a two-letter name for a transfer", () => {
    expect(isOwnAccountTransfer({ account: "CUSTOM-1", name: "Cuota de manejo Bancolombia" }, banks)).toBe(false);
    expect(isOwnAccountTransfer({ account: "CUSTOM-1", name: "Menu del dia" }, banks)).toBe(false);
    expect(isOwnAccountTransfer({ account: "CUSTOM-2", name: "Recarga Bancolombia" }, banks)).toBe(true);
  });
});

describe("money input", () => {
  it("keeps the sign on the first number of a sum", () => {
    expect(parseMoneyInput("-1000+500", { currency: "COP" })).toBe(-500);
    expect(parseMoneyInput("-1000-500", { currency: "COP" })).toBe(-1500);
    expect(parseMoneyInput("-1.400", { currency: "COP" })).toBe(-1400);
  });

  it("ignores a second separator after the decimals", () => {
    for (const typed of ["1.400,50,", "1.400,50."]) {
      expect(parseMoneyInput(typed, { currency: "COP" })).toBe(1400.5);
    }
  });
});
