import { describe, expect, it } from "vitest";
import { ownAccountByLastDigits } from "@/lib/own-money";

const own = [{ accountNumber: "00000000001" }, { accountNumber: "3000000001" }, { accountNumber: "300 000 4242" }, { accountNumber: "CUSTOM-1700000009999" }, { accountNumber: null }];

describe("ownAccountByLastDigits", () => {
  it("finds the account that ends like that, also with every digit of it", () => {
    expect(ownAccountByLastDigits("Transferencia a cuenta *4242", "00000000001", own)).toBe("3000004242");
    expect(ownAccountByLastDigits("Transferiste a la cuenta *3000004242", "00000000001", own)).toBe("3000004242");
  });

  it("never guesses", () => {
    // Two other accounts end in 0001 when the row is in neither of them.
    expect(ownAccountByLastDigits("Transferencia a cuenta *0001", "TC1", own)).toBeNull();
    expect(ownAccountByLastDigits("Compra en Tienda *4242", "00000000001", own)).toBeNull();
    expect(ownAccountByLastDigits("Transferencia a cuenta *9999", "00000000001", own)).toBeNull();
    expect(ownAccountByLastDigits("Transferencia 4242", "00000000001", own)).toBeNull();
  });
});
