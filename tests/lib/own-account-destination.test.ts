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

  it("recognises formatted match names and keeps short or foreign numbers out", () => {
    const dashed = [{ accountNumber: "CUSTOM-1700000005555", matchNames: '["320-578-4559"]' }];
    const prefixed = [{ accountNumber: "CUSTOM-1700000006666", matchNames: '["+57 320 578 4559"]' }];
    expect(ownAccountByDestination("3205784559", "00000000001", dashed)).toBe("CUSTOM-1700000005555");
    expect(ownAccountByDestination("3205784559", "00000000001", prefixed)).toBe("CUSTOM-1700000006666");
    expect(ownAccountByDestination("5784559", "00000000001", dashed)).toBeNull();
    expect(ownAccountByDestination("3999990001", "00000000001", dashed)).toBeNull();
    expect(ownAccountByDestination("1700000009999", "00000000001", [{ accountNumber: "CUSTOM-1700000009999" }])).toBeNull();
  });

  it("returns null when two own accounts match the same destination number", () => {
    const ambiguous = [
      { accountNumber: "00000000001" },
      { accountNumber: "3000000001" },
      { accountNumber: "CUSTOM-1700000009999", matchNames: '["3000000001"]' },
    ];
    expect(ownAccountByDestination("3000000001", "00000000001", ambiguous)).toBeNull();
  });
});
