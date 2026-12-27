import { describe, expect, it } from "vitest";
import { displayCase } from "@/lib/display-case";

describe("displayCase", () => {
  it("title-cases all-caps bank texts and leaves the rest alone", () => {
    expect(displayCase("UBR* PENDING.UBER.COM")).toBe("Ubr* Pending.Uber.Com");
    expect(displayCase("DROGUERÍA ÉXITO")).toBe("Droguería Éxito");
    expect(displayCase("Cena familiar")).toBe("Cena familiar");
  });
});
