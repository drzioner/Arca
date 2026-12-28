import { describe, expect, it } from "vitest";
import { ownAccountByDestination } from "@/lib/own-money";

const own = [{ accountNumber: "00000000001" }, { accountNumber: "3000000001" }, { accountNumber: "CUSTOM-1700000009999", matchNames: '["3000004242", "*4242"]' }];

describe("ownAccountByDestination", () => {
  it("finds the account by its whole number, also kept as another name", () => {
    expect(ownAccountByDestination("3000000001", "00000000001", own)).toBe("3000000001");
    expect(ownAccountByDestination("3000004242", "00000000001", own)).toBe("CUSTOM-1700000009999");
  });

  it("never guesses from a few digits or somebody else's number", () => {
    expect(ownAccountByDestination("4242", "00000000001", own)).toBeNull();
    expect(ownAccountByDestination("3999994242", "00000000001", own)).toBeNull();
    expect(ownAccountByDestination(undefined, "00000000001", own)).toBeNull();
  });
});
