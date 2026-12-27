// The figures of an AI answer. The app computes and formats every figure it sends; this
// is the net under that rule: an amount the model rewrote its own way is put back in the
// app's format, and a number that is not in the input makes the answer unusable.
// Pure, so tests can feed it any answer.

/** The figures found in the input of one request. */
export interface InputFigures {
  /** Amounts, each with the exact text the app wrote for it. */
  money: { value: number; text: string }[];
  percents: number[];
  /** Every other number: days, months, counts, years. */
  numbers: number[];
}

export type Checked<T> = { ok: true; value: T } | { ok: false; problem: string };

/** A number with its grouping and decimal marks ("10.453.000", "10 453 000", "2,3"). */
const NUMBER = /(?<![\d.,])(?:\d{1,3}([.,\u00a0\u202f\u2009 ])\d{3}(?:\1\d{3})*(?!\d)(?:[.,]\d{1,2}(?!\d))?|\d+(?:[.,]\d+)?)/g;
const CURRENCY_BEFORE = /(?:[$€£]|(?<![\p{L}])(?:COP|EUR|USD|GBP))\s?[-−]?\s?$/u;
const CURRENCY_AFTER = /^\s?(?:(?:COP|EUR|USD|GBP|pesos?|euros?)(?![\p{L}])|€)/iu;
const PERCENT_AFTER = /^\s?(?:%|(?:por ciento|percent|procent)(?![\p{L}]))/iu;
const SCALE_AFTER = /^\s?(mil|millones|millón|k|thousand|million|duizend|miljoen)(?![\p{L}])/iu;
const THOUSANDS = new Set(["mil", "k", "thousand", "duizend"]);

/** The smallest bare number that is read as an amount rather than a count or a day. */
const BARE_AMOUNT_MIN = 100;

export function parseFigure(token: string): number {
  const compact = token.replace(/[\u00a0\u202f\u2009 ]/g, "");
  if (!/^\d{1,3}([.,])\d{3}(?:\1\d{3})*(?:[.,]\d{1,2})?$/.test(compact)) return Number(compact.replace(",", "."));
  const decimals = /[.,](\d{1,2})$/.exec(compact);
  const whole = (decimals ? compact.slice(0, -decimals[0].length) : compact).replace(/[.,]/g, "");
  return Number(decimals ? `${whole}.${decimals[1]}` : whole);
}

interface Mention {
  start: number;
  end: number;
  /** The number itself, without the currency around it. */
  digits: string;
  raw: string;
  value: number;
  money: boolean;
  percent: boolean;
  scaled: boolean;
}

function mentions(text: string): Mention[] {
  return [...text.matchAll(NUMBER)].map((match) => {
    let start = match.index;
    let end = start + match[0].length;
    const after = () => text.slice(end);
    const before = CURRENCY_BEFORE.exec(text.slice(0, start));
    const percent = PERCENT_AFTER.test(after());
    let value = parseFigure(match[0]);
    let money = false;
    let scaled = false;
    const scale = SCALE_AFTER.exec(after());
    if (scale) {
      value *= THOUSANDS.has(scale[1].toLowerCase()) ? 1_000 : 1_000_000;
      end += scale[0].length;
      scaled = true;
    }
    if (before) {
      start -= before[0].length;
      money = true;
    }
    const suffix = CURRENCY_AFTER.exec(after());
    if (suffix) {
      end += suffix[0].length;
      money = true;
    }
    return { start, end, digits: match[0], raw: text.slice(start, end).trim(), value, money, percent, scaled };
  });
}

/** Non-breaking spaces and hyphens and stray markdown, which models like and nobody wants. */
function tidy(text: string): string {
  return text.replace(/[\u00a0\u202f\u2009]/g, " ").replace(/\u2011/g, "-").replace(/\*\*/g, "").trim();
}

export function collectFigures(input: unknown): InputFigures {
  const figures: InputFigures = { money: [], percents: [], numbers: [] };
  const walk = (node: unknown) => {
    if (typeof node === "number") figures.numbers.push(Math.abs(node));
    else if (typeof node === "string") {
      const text = tidy(node);
      for (const m of mentions(text)) {
        if (m.percent) figures.percents.push(m.value);
        else if (m.money) figures.money.push({ value: m.value, text: text.slice(m.start, m.end).trim() });
        else figures.numbers.push(m.value);
      }
    } else if (node && typeof node === "object") Object.values(node).forEach(walk);
  };
  walk(input);
  return figures;
}

const near = (list: readonly number[], value: number) => list.some((n) => Math.abs(n - value) < 0.005);

/** `text` with every amount written the app's way, or the first figure the input lacks. */
export function checkFigures(text: string, figures: InputFigures): Checked<string> {
  const clean = tidy(text);
  let out = "";
  let copied = 0;
  for (const m of mentions(clean)) {
    // Less than one unit apart: the model kept or dropped the cents.
    const amount = figures.money.find((f) => Math.abs(f.value - m.value) < 1);
    let replacement: string | null = null;
    if (m.percent) {
      if (!near(figures.percents, m.value)) return { ok: false, problem: m.raw };
      // "$11 %": a currency sign on a percentage is a slip.
      if (m.money) replacement = m.digits;
    } else if (m.money) {
      if (!amount) return { ok: false, problem: m.raw };
      replacement = amount.text;
    } else if (near(figures.numbers, m.value) || near(figures.percents, m.value)) {
      continue;
    } else if (amount && m.value >= BARE_AMOUNT_MIN) {
      replacement = amount.text;
    } else {
      return { ok: false, problem: m.raw };
    }
    if (replacement == null) continue;
    // The matched span may start with the space after the currency symbol.
    const lead = clean.slice(m.start, m.end).match(/^\s*/)![0];
    out += clean.slice(copied, m.start) + lead + replacement;
    copied = m.end;
  }
  return { ok: true, value: out + clean.slice(copied) };
}

/** checkFigures over every string of a model answer. */
export function checkAnswerFigures<T>(answer: T, figures: InputFigures): Checked<T> {
  let problem: string | null = null;
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const checked = checkFigures(node, figures);
      if (checked.ok) return checked.value;
      problem ??= `the figure "${checked.problem}" is not in the input: copy amounts, percentages and dates exactly as written there and write no other number`;
      return node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    return node;
  };
  const value = walk(answer) as T;
  return problem ? { ok: false, problem } : { ok: true, value };
}

/** Advice to put money away or pay extra, unless it is told not to. */
const SAVING_ADVICE: Record<string, RegExp> = {
  es: /(?<!(?:no|sin|ni) )(?<![\p{L}])(ahorra|ahorren|ahorrar|aparta|apartar|guarda|guardar|invierte|invertir|adelanta|adelantar|abona(?! a tiempo)|abonar(?! a tiempo)|abono extra|pago extra)(?![\p{L}])/iu,
  en: /(?<!(?:don't|not|no|without) )(?<![\p{L}])(save|set aside|put aside|invest|extra payment|pay extra|overpay)(?![\p{L}])/iu,
  nl: /(?<!(?:niet|geen) )(?<![\p{L}])(spaar|zet [^.]{0,30}opzij|beleg|extra aflossen|los extra af)(?![\p{L}])/iu,
};

/** While money is missing, advice to save or pay extra makes the answer unusable. */
export function checkNoSaving(texts: readonly string[], locale: string): string | null {
  const pattern = SAVING_ADVICE[locale] ?? SAVING_ADVICE.en;
  return texts.some((t) => pattern.test(t))
    ? "money is missing until the next payday: do not suggest saving, investing or paying extra on debts"
    : null;
}
