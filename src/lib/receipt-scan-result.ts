// Turns a transcribed receipt scan (a vision model that only reads text, such as
// glm-ocr) into the same fields the JSON scan mode returns. Pure and database-free.

import { extractReceiptTotal } from "./receipt-total";

export type ReceiptScanStrategy = "json" | "transcribe";

export type ReceiptScanFields = {
  name: string | null;
  amount: number | null;
  date: string | null;
  needsReview: boolean;
  reviewReason: string | null;
};

const MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

const NAME_STOP_WORDS = [
  "comprobante",
  "transacción",
  "transaccion",
  "transferencia",
  "recibo",
  "tirilla",
  "total",
  "valor",
  "pago",
  "factura",
  "detalle",
  "confirmar",
  "compra",
  "envío",
  "envio",
  "exitosa",
  "exitoso",
  "listo",
  "finalizar",
  "compartir",
  "ayuda",
  "cerrar",
  "buscar",
  "comprar",
  "fecha",
  "cuenta",
  "banco",
  "verificar",
  "escanea",
  "movimiento",
  "número",
  "numero",
  "autorización",
  "autorizacion",
  "aprobación",
  "aprobacion",
  "costo",
  "producto",
  "referencia",
];

type DateCandidate = { index: number; year: number; month: number; day: number };

function isValidDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function toIso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function findDates(normalized: string): DateCandidate[] {
  const candidates: DateCandidate[] = [];

  for (const m of normalized.matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{4})/g)) {
    candidates.push({ index: m.index ?? 0, day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) });
  }
  for (const m of normalized.matchAll(/(\d{1,2})-(\d{1,2})-(\d{4})/g)) {
    candidates.push({ index: m.index ?? 0, day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) });
  }
  for (const m of normalized.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    candidates.push({ index: m.index ?? 0, year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) });
  }
  for (const m of normalized.matchAll(/(\d{1,2})\s+de\s+([a-z]+)\s+de\s+(\d{4})/g)) {
    const month = MONTHS[m[2]];
    if (month) candidates.push({ index: m.index ?? 0, day: Number(m[1]), month, year: Number(m[3]) });
  }
  for (const m of normalized.matchAll(/([a-z]+)\s+(\d{1,2})\s+de\s+(\d{4})/g)) {
    const month = MONTHS[m[1]];
    if (month) candidates.push({ index: m.index ?? 0, month, day: Number(m[2]), year: Number(m[3]) });
  }

  return candidates.sort((a, b) => a.index - b.index);
}

function extractDate(text: string): string | null {
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  for (const candidate of findDates(normalized)) {
    if (isValidDate(candidate.year, candidate.month, candidate.day)) {
      return toIso(candidate.year, candidate.month, candidate.day);
    }
  }
  return null;
}

function isMerchantLine(line: string): boolean {
  if (line.length > 40) return false;
  if (/\d/.test(line)) return false;
  if ((line.match(/\p{L}/gu) ?? []).length < 3) return false;
  const lower = line.toLowerCase();
  return !NAME_STOP_WORDS.some((word) => lower.includes(word));
}

function extractName(text: string): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (isMerchantLine(line)) return line;
  }
  return null;
}

export function receiptScanStrategy(model: string): ReceiptScanStrategy {
  return model.toLowerCase().includes("glm-ocr") ? "transcribe" : "json";
}

export function fieldsFromTranscript(text: string): ReceiptScanFields {
  const total = extractReceiptTotal(text);
  const amount = total.ok ? total.amount : null;
  const needsReview = !total.ok;
  const reviewReason = total.ok ? null : total.reason;

  return {
    name: extractName(text),
    amount,
    date: extractDate(text),
    needsReview,
    reviewReason,
  };
}
