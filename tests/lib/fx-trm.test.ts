import { afterEach, describe, expect, it, vi } from "vitest";
import { clearTrmCache, convertUsdToCop, getUsdCopTrm } from "@/lib/fx-trm";

// Invented TRM payload in the shape datos.gov.co returns (verified live 2026-12-24:
// a Sunday is covered by a validity range spanning the weekend).
const ROW = [{ valor: "3445.69", unidad: "COP", vigenciadesde: "2026-12-19T00:00:00.000", vigenciahasta: "2026-12-21T00:00:00.000" }];

function fakeFetch(payload: unknown, ok = true) {
  return vi.fn(async () => new Response(JSON.stringify(payload), { status: ok ? 200 : 503 })) as unknown as typeof fetch;
}

afterEach(() => clearTrmCache());

describe("getUsdCopTrm", () => {
  it("reads the rate whose validity range covers a weekend date, sending only the date", async () => {
    const fetchFn = fakeFetch(ROW);
    const trm = await getUsdCopTrm("2026-12-20", fetchFn);
    expect(trm).toEqual({ rate: 3445.69, validFrom: "2026-12-19", validTo: "2026-12-21" });
    const url = String((fetchFn as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]);
    expect(url).toContain("vigenciadesde");
    expect(url).toContain("2026-12-20");
    expect(url).not.toContain("amount");
    expect(url).not.toContain("account");
  });

  it("caches the rate per date", async () => {
    const fetchFn = fakeFetch(ROW);
    await getUsdCopTrm("2026-12-20", fetchFn);
    await getUsdCopTrm("2026-12-20", fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns null instead of guessing on any failure", async () => {
    expect(await getUsdCopTrm("2026-12-20", fakeFetch(ROW, false))).toBeNull();
    expect(await getUsdCopTrm("2026-12-20", fakeFetch([]))).toBeNull();
    expect(await getUsdCopTrm("2026-12-20", fakeFetch([{ valor: "0" }]))).toBeNull();
    const throwing = vi.fn(async () => { throw new Error("network"); }) as unknown as typeof fetch;
    expect(await getUsdCopTrm("2026-12-20", throwing)).toBeNull();
  });

  it("returns null on a malformed row instead of throwing", async () => {
    const [good] = ROW;
    const bad = [
      null,
      { ...good, valor: true },
      { ...good, valor: "  " },
      { ...good, valor: [3445] },
      { ...good, unidad: "USD" },
      { ...good, vigenciadesde: "2026-02-30T00:00:00.000" },
      { ...good, vigenciahasta: "zzzz" },
    ];
    for (const row of bad) expect(await getUsdCopTrm("2026-12-20", fakeFetch([row]))).toBeNull();
    expect(await getUsdCopTrm("2026-12-20", fakeFetch([{ ...good, valor: 3445.69, unidad: undefined }]))).toMatchObject({ rate: 3445.69 });
  });

  it("refuses a rate whose validity does not cover the date", async () => {
    expect(await getUsdCopTrm("2026-12-25", fakeFetch(ROW))).toBeNull();
  });
});

describe("convertUsdToCop", () => {
  it("multiplies and rounds to cents", () => {
    expect(convertUsdToCop(50, 3445.69)).toBe(172284.5);
    expect(convertUsdToCop(10.5, 4000)).toBe(42000);
  });
});
