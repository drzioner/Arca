import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Amount } from "@/components/clear/amount";

const render = (value: number) => renderToStaticMarkup(createElement(Amount, { value, whole: true, compact: 7, fit: true }));
const divisor = (html: string) => Number(/100cqw \/ ([\d.]+)/.exec(html)?.[1]);
const shown = (html: string) => />([^<]+)<\/span>/.exec(html)?.[1] ?? "";

describe("a fitted figure", () => {
  it("is sized for the short form when it goes compact", () => {
    const html = render(14_867_540);
    expect(divisor(html)).toBe(shown(html).length);
    // Shorter than the exact figure it replaced (symbol plus "14.867.540").
    expect(divisor(html)).toBeLessThan("€14.867.540".length);
  });

  it("is sized for the exact figure when that one is shown", () => {
    const html = render(500);
    expect(divisor(html)).toBe(shown(html).length);
  });
});
