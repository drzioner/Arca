// How banks name a charge that is not final yet, and money given back. Free of the
// database so the schema's one-time backfill and the app share it.

/** Holds: "SERVICE* TEMP AUTH", Uber's "PENDING.UBER.COM", pre-authorisations. A card
 *  statement prints some of these for final charges, so only alerts are marked. */
export const PROVISIONAL_TEXT = /\btemp(orary)? ?auth\b|pending\.uber|\bubr\* ?pending|\bpre-?auth|autorizaci[oó]n temporal/i;

export const REVERSAL_TEXT = /reembols|devoluci|devuelt|reverso|reversi[oó]n|anulac|anulad|refund/i;

const REVERSAL_WORDS = new Set(["REEMBOLSO", "DEVOLUCION", "DEVUELTO", "DEVUELTA", "REVERSO", "REVERSION", "ANULACION", "ANULADA", "ANULADO", "REFUND"]);

/** A reversal with no merchant in it: every word says only that money came back. */
export function isUnnamedReversal(text: string): boolean {
  const tokens = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((word) => word.length >= 4);
  return tokens.length > 0 && tokens.every((word) => REVERSAL_WORDS.has(word));
}

/** Words that say nothing about who charged. */
const GENERIC = new Set([
  "PENDING", "TEMP", "TEMPORARY", "AUTH", "TRIP", "REEMBOLSO", "DEVOLUCION", "REVERSO", "REVERSION",
  "ANULACION", "REFUND", "COMPRA", "PAGO", "TRANSACCION", "AUTORIZACION", "TEMPORAL",
  "TIENDA", "BANCO", "CUENTA", "TRANSFERENCIA", "MOVIMIENTO", "DESDE", "HACIA", "ESTABLECIMIENTO",
  "COMERCIO", "SUCURSAL", "VIRTUAL", "LOCAL", "SERVICIO", "SERVICIOS",
]);

/** The words of a description that name the merchant. */
export function merchantWords(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((word) => word.length >= 4 && !GENERIC.has(word));
}

export const sameMerchant = (a: string, b: string): boolean => {
  const words = new Set(merchantWords(a));
  return merchantWords(b).some((word) => words.has(word));
};
