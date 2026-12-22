// The usury rate: reading the dataset (real rows of pare-7x5i in the fixture) and the
// monthly refresh against a throwaway database, never the network.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exceedsUsury, isReferenceStale, parseRateRows, usuryFromTibc } from "@/lib/rate-reference";
import { clearFixtures, migrateTestDb, removeTestDb } from "../helpers/test-db";

const body = fs.readFileSync(path.join(import.meta.dirname, "..", "fixtures", "tibc-pare-7x5i.json"), "utf8");
const rows = JSON.parse(body) as Record<string, unknown>[];
const december = rows.find((r) => r.modalidad === "CONSUMO Y ORDINARIO" && String(r.vigencia_desde).startsWith("2026-12"))!;
const AT = "2026-12-22T12:00:00.000Z";
const parse = (list: unknown, today = "2026-12-22") => parseRateRows(list, today, AT);

describe("parseRateRows", () => {
  it("takes the consumer rate in force among the other modalities", () => {
    expect(rows.length).toBeGreaterThan(2);
    expect(parse(rows)).toEqual({ tibc: 19.51, usury: 29.27, validFrom: "2026-12-01", validTo: "2026-12-31", resolution: "1908", fetchedAt: AT });
    expect(parse([...rows].reverse())).toMatchObject({ validFrom: "2026-12-01" });
  });

  it("leaves next month's rate for next month", () => {
    const january = { ...december, vigencia_desde: "2027-01-01T00:00:00.000", vigencia_hasta: "2027-01-31T00:00:00.000", interes_bancario_corriente: "20.00%" };
    expect(parse([january, ...rows], "2026-12-31")).toMatchObject({ tibc: 19.51 });
    expect(parse([january, ...rows], "2027-01-01")).toMatchObject({ tibc: 20, usury: 30 });
  });

  it("refuses rates and dates that can't be right", () => {
    const bad = (over: Record<string, unknown>) => parse([{ ...december, ...over }]);
    for (const rate of ["0%", "1.95%", "48.79%", "1951%", "-19.51%", "", "n/a", null, 19.51, "19.51% x"]) expect(bad({ interes_bancario_corriente: rate }), String(rate)).toBeNull();
    for (const day of [null, "soon", "2026-13-01T00:00:00.000", "2026-02-30T00:00:00.000"]) expect(bad({ vigencia_desde: day }), String(day)).toBeNull();
    expect(bad({ vigencia_hasta: "2026-11-30T00:00:00.000" })).toBeNull();
    expect(bad({ modalidad: "CONSUMO BAJO MONTO" })).toBeNull();
    for (const answer of [null, {}, [], "x", [null, 3]]) expect(parse(answer)).toBeNull();
  });
});

describe("the checks", () => {
  const reference = parse(rows)!;

  it("rounds 1.5 × TIBC half up", () => {
    expect([usuryFromTibc(19.51), usuryFromTibc(18.89), usuryFromTibc(20)]).toEqual([29.27, 28.34, 30]);
  });

  it("flags only a rate above it", () => {
    expect([29.27, 29.28, 0, null].map((ea) => exceedsUsury(ea, reference))).toEqual([false, true, false, false]);
    expect(exceedsUsury(99, null)).toBe(false);
  });

  it("is stale after 45 days", () => {
    expect(isReferenceStale(reference, "2027-01-15")).toBe(false);
    expect(isReferenceStale(reference, "2027-01-16")).toBe(true);
  });
});

describe("refreshRateReference", () => {
  beforeAll(() => migrateTestDb());
  afterAll(() => removeTestDb());
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await clearFixtures();
    await currency("COP");
  });

  async function currency(value: string) {
    const { db } = await import("@/db");
    const { appSettings } = await import("@/db/schema");
    await db.insert(appSettings).values({ key: "default_currency", value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  }
  const store = () => import("@/lib/rate-reference-store");
  const answers = (text: string, status = 200) => vi.fn<typeof fetch>(async () => new Response(text, { status }));
  const refresh = async (fetchImpl: typeof fetch, now: string) => (await store()).refreshRateReference({ fetchImpl, now: new Date(now) });

  it("stores the rate, then asks nothing until it runs out", async () => {
    const fetchImpl = answers(body);
    expect(await refresh(fetchImpl, "2026-12-22T12:00:00Z")).toBe("updated");
    expect(await (await store()).getRateReference()).toMatchObject({ tibc: 19.51, usury: 29.27 });
    expect(await refresh(fetchImpl, "2026-12-31T23:00:00Z")).toBe("not-due");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("sends a fixed query and nothing about the household", async () => {
    const fetchImpl = answers(body);
    await refresh(fetchImpl, "2026-12-22T12:00:00Z");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(new URL(String(url)).origin + new URL(String(url)).pathname).toBe("https://www.datos.gov.co/resource/pare-7x5i.json");
    expect([...new URL(String(url)).searchParams.keys()]).toEqual(["$where", "$order", "$limit"]);
    expect(init?.headers).toEqual({ Accept: "application/json", "User-Agent": "rate-reference/1.0" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.body).toBeUndefined();
  });

  it("asks nothing in another currency", async () => {
    await currency("EUR");
    const fetchImpl = answers(body);
    expect(await refresh(fetchImpl, "2026-12-22T12:00:00Z")).toBe("not-cop");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps the last good rate whatever goes wrong, and tries again a day later", async () => {
    await refresh(answers(body), "2026-12-22T12:00:00Z");
    const good = await (await store()).getRateReference();
    const failures: (typeof fetch)[] = [
      async () => { throw new TypeError("fetch failed"); },
      async () => { throw new DOMException("timed out", "TimeoutError"); },
      answers("down", 503),
      answers("<html>challenge</html>"),
      answers("[]"),
      answers(JSON.stringify([{ ...december, vigencia_desde: "2027-01-01T00:00:00.000", vigencia_hasta: "2027-01-31T00:00:00.000", interes_bancario_corriente: "195.1%" }])),
      answers(" ".repeat(100_001)),
    ];
    for (const [i, fails] of failures.entries()) {
      expect(await refresh(fails, `2027-01-${10 + i}T12:00:00Z`), `failure ${i}`).toBe("failed");
      expect(await (await store()).getRateReference()).toEqual(good);
    }
    const fetchImpl = answers(body);
    expect(await refresh(fetchImpl, "2027-01-16T13:00:00Z")).toBe("not-due");
    // A day later the dataset still ends in December.
    expect(await refresh(fetchImpl, "2027-01-17T12:00:00Z")).toBe("unchanged");
    expect(await (await store()).getRateReference()).toEqual(good);
  });

  it("changes month at midnight in Bogotá", async () => {
    const { bogotaToday } = await store();
    expect(bogotaToday(new Date("2027-01-01T04:59:00Z"))).toBe("2026-12-31");
    expect(bogotaToday(new Date("2027-01-01T05:00:00Z"))).toBe("2027-01-01");
  });
});
