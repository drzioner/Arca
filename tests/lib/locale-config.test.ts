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

  it("formats negative money and the scaled forecast threshold in Spanish notifications", () => {
    setCurrentCurrency("COP");
    const text = renderNotice(
      {
        title: "notifications.kinds.forecastShortfall.title",
        body: "notifications.kinds.forecastShortfall.body",
        params: JSON.stringify({ amount: -4_200_000, threshold: 500_000, date: "2026-10-27" }),
      },
      "es",
    );
    expect(text.body).toContain("−$4.200.000");
    expect(text.body).toContain("$500.000");
    expect(text.body).not.toContain("$-");
  });

  it("shows today's scaled threshold on a notice that stored the old €500 default", () => {
    setCurrentCurrency("COP");
    const text = renderNotice(
      {
        title: "notifications.kinds.forecastShortfall.title",
        body: "notifications.kinds.forecastShortfall.body",
        params: JSON.stringify({ amount: -4_200_000, threshold: 500, date: "2026-10-27" }),
      },
      "es",
    );
    expect(text.body).toContain("−$4.200.000");
    expect(text.body).toContain("$500.000");
    expect(text.body).toContain("aviso de $500.000.");
  });
});
