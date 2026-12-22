import { afterEach, describe, expect, it } from "vitest";
import { intlLocale, localeNames, locales, parseLocale } from "@/i18n/config";
import { setCurrentCurrency } from "@/lib/format";
import { renderNotice } from "@/lib/notification-text";

afterEach(() => setCurrentCurrency("EUR"));

describe("Spanish locale", () => {
  it("is a supported locale with its own name and es-CO Intl tag", () => {
    expect(locales).toEqual(["en", "nl", "es"]);
    expect(parseLocale("es")).toBe("es");
    expect(localeNames.es).toBe("Español");
    expect(intlLocale("en")).toBe("en-GB");
    expect(intlLocale("nl")).toBe("nl-NL");
    expect(intlLocale("es")).toBe("es-CO");
    expect(intlLocale("unknown")).toBe("en-GB");
  });

  it("renders notifications in Spanish with COP amounts and es-CO dates", () => {
    setCurrentCurrency("COP");
    const text = renderNotice(
      {
        title: "notifications.kinds.billDueSoon.title",
        body: "notifications.kinds.billDueSoon.body",
        params: JSON.stringify({ name: "Arriendo", amount: 12500, date: "2026-10-18", days: 3 }),
      },
      "es",
    );
    expect(text.title).toContain("Arriendo");
    expect(text.title).not.toBe("notifications.kinds.billDueSoon.title");
    expect(text.body).toContain("$12.500");
    expect(text.body).toMatch(/18.*oct/);
  });
});
