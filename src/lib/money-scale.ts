// Amounts that decide something on screen (when a balance is "getting low", how big a
// dot is) are written once, in euros, and read at the currency's everyday scale. Pure,
// so client components share it.

/** How many of the currency make an amount of the same everyday weight as one euro. */
const UNITS_PER_EURO: Record<string, number> = { COP: 1000 };

/** `euros` as an amount of `currency`: 500 is €500, or $500.000 in pesos. */
export function scaledAmount(euros: number, currency: string): number {
  return euros * (UNITS_PER_EURO[currency] ?? 1);
}
