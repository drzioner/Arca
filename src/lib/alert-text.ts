// Parses the text of a bank e-mail alert (or its OCR from a screenshot) into the fields
// the add-transaction form pre-fills: src/app/api/transactions/parse-alert. Pure text
// work — no database, no network — so the patterns can be tested byte for byte
// (tests/lib/alert-text.test.ts). The result is a suggestion only: the user confirms
// every field, nothing is saved automatically.
//
// Screenshots come through OCR, so the text arrives with line breaks, doubled spaces and
// the odd stray character; every pattern works on the whitespace-normalised text and
// tolerates the small variations an OCR makes (optional accents, missing "de", masked
// digits with any number of asterisks). Amount formats differ between the e-mail kinds
// and are kept exact: "$10,453,000.00" (US: commas thousands, dot decimals) versus
// "COP13.000,00" (Colombian: dots thousands, comma decimals).

import { isValidISODate } from "@/lib/date-valid";

export interface ParsedAlert {
  /** "income" / "expense" when the wording says so, null when the user must pick. */
  direction: "income" | "expense" | null;
  amount: number | null;
  /** ISO YYYY-MM-DD, or null when the text has no single readable date. */
  date: string | null;
  /** The sender of a payment, the transfer's counterpart or the shop, as written. */
  name: string | null;
  /** The account or card digits the alert names ("**1234"), when present. */
  accountDigits: string | null;
  /** Payroll wording ("pago de Nómina"): file under the household's Salary category. */
  salary: boolean;
}

/** All whitespace (line breaks, tabs, runs of spaces) becomes one space. */
export function normalizeAlertText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/**
 * "$10,453,000.00" and friends, with the decimal separator convention stated: "us" reads
 * commas as thousands and the dot as decimals, "co" the Colombian way round. Where only
 * one separator appears, whole groups of three decide (so "COP13.000" is 13000 and
 * "$10,45" — a mistyped decimal — is 10.45). Returns null for anything unreadable.
 */
export function parseAlertAmount(token: string, style: "us" | "co"): number | null {
  const cleaned = token.replace(/[^\d.,]/g, "");
  if (!/\d/.test(cleaned)) return null;
  const groups = cleaned.split(/[.,]/);
  let canonical: string;
  if (groups.length === 1) {
    canonical = cleaned;
  } else if (cleaned.includes(style === "us" ? "." : ",")) {
    // Both separators (or the stated decimal one): the last group is the decimals and
    // the other separator is thousands — already stripped by the join above; the
    // decimal separator becomes a dot for parseFloat.
    canonical = `${groups.slice(0, -1).join("")}.${groups[groups.length - 1]}`;
  } else {
    // Only thousands separators: they must divide whole groups of three, else the lone
    // separator was really a decimal ("$230,000" is 230000, "$10,45" is 10.45).
    const [, ...rest] = groups;
    const allThree = rest.every((group) => group.length === 3);
    canonical = allThree ? groups.join("") : groups.join(".");
  }
  const value = Number.parseFloat(canonical);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** "23/12/2026" and "05/12/26" → ISO, checked as a real calendar date; null otherwise. */
export function parseAlertDate(token: string): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(token.trim());
  if (!match) return null;
  const day = match[1].padStart(2, "0");
  const month = match[2].padStart(2, "0");
  const year = match[3].length <= 2 ? `20${match[3].padStart(2, "0")}` : match[3];
  const iso = `${year}-${month}-${day}`;
  return isValidISODate(iso) ? iso : null;
}

// Money after "$" or "COP", with optional space. The token stops at the first character
// a money amount cannot contain — OCR can glue the next word on ("$230,000.00de"), and
// the exact formats of the known patterns are parsed by their own captures before this
// loose one ever runs.
const LOOSE_MONEY = /(?:\$|COP)\s?([\d.,]+)/gi;
const ANY_DATE = /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;

function cleanName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").replace(/[.,;:]+$/, "").trim();
  return name || null;
}

/**
 * Parses an alert's text. Known Bancolombia wordings are matched by their patterns; any
 * other text falls back to the largest labelled money amount (and a date only when the
 * text shows exactly one), leaving the direction for the user to choose.
 */
export function parseAlertText(raw: string): ParsedAlert {
  const text = normalizeAlertText(raw);

  // "Recibiste un pago de Nomina de ACME SAS por $10,453,000.00 en tu cuenta de Ahorros
  //  el 23/12/2026 a las 17:12." — a payroll credit.
  const payroll =
    /recibiste un pago de n[oó]mina(?:\s+de)?\s+(.+?)\s+por\s+\$\s*([\d.,]+)\s+en tu cuenta(?:\s+de)?\s+(?:ahorros|corriente)\s+el\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(text);
  if (payroll) {
    return {
      direction: "income",
      amount: parseAlertAmount(payroll[2], "us"),
      date: parseAlertDate(payroll[3]),
      name: cleanName(payroll[1]),
      accountDigits: null,
      salary: true,
    };
  }

  // "Recibiste una transferencia por $230,000.00 de NAME en tu cuenta **1234, el 05/12/26
  //  a las 10:15" — money in from somebody, with the account's last digits.
  const transfer =
    /recibiste una transferencia por\s+\$\s*([\d.,]+)\s+de\s+(.+?)\s+en tu cuenta\s*\*{0,2}\s?(\d[\d ]*)\s*,?\s*el\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(text);
  if (transfer) {
    return {
      direction: "income",
      amount: parseAlertAmount(transfer[1], "us"),
      date: parseAlertDate(transfer[4]),
      name: cleanName(transfer[2]),
      accountDigits: transfer[3].replace(/\s+/g, ""),
      salary: false,
    };
  }

  // "Compraste COP13.000,00 en SHOP con tu T.Cred *1234, el 05/12/2026 a las 10:15" — a
  // card purchase (credit or debit).
  const purchase =
    /compraste\s+(?:COP)?\s*([\d.,]+)\s+en\s+(.+?)\s+con tu t\.\s?(?:cr[eé]d|d[eé]b)\w*\s*\*{0,2}\s?(\d[\d]*)\s*,?\s*el\s+(\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(text);
  if (purchase) {
    return {
      direction: "expense",
      amount: parseAlertAmount(purchase[1], "co"),
      date: parseAlertDate(purchase[4]),
      name: cleanName(purchase[2]),
      accountDigits: purchase[3].replace(/\s+/g, ""),
      salary: false,
    };
  }

  // Fallback for every other text: the largest labelled amount, and a date only when the
  // text names exactly one. Direction stays null — the user picks it in the form.
  const amounts = [...text.matchAll(LOOSE_MONEY)].map((match) => ({
    token: match[1],
    style: (match[0].toUpperCase().startsWith("COP") ? "co" : "us") as "us" | "co",
  }));
  let amount: number | null = null;
  for (const { token, style } of amounts) {
    const value = parseAlertAmount(token, style);
    if (value != null && (amount == null || value > amount)) amount = value;
  }
  const dates = [...new Set([...text.matchAll(ANY_DATE)].map((match) => parseAlertDate(match[0])).filter(Boolean) as string[])];
  return {
    direction: null,
    amount,
    date: dates.length === 1 ? dates[0] : null,
    name: null,
    accountDigits: null,
    salary: false,
  };
}
