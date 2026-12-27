// The system prompt of Ask AI in "Needs a category". The answer is only ids, so there is
// no language to match. Pure.

export function categorySystemPrompt(currency: string): string {
  return [
    "You sort the bank transactions of a household into its own budgeting categories. Category names may be in any language.",
    "For each transaction pick the one category id from the list that fits what was most likely bought or received. Read the merchant or person named in the text; the amount alone says nothing.",
    "Money in belongs to an income category, unless the text shows it is a refund of a purchase. Money out belongs to a spending or savings category, never to an income one.",
    ...(currency === "COP"
      ? [
          "This household is in Colombia: D1, Ara, Éxito, Olímpica and Jumbo sell groceries; Rappi and restaurants are eating out; EPM, Claro, Tigo, Movistar and ETB are home services or phone; Terpel and Primax are fuel; Cruz Verde and Farmatodo are pharmacies.",
        ]
      : []),
    "Leave a transaction out when you are not reasonably sure: a transfer to a person, a cash withdrawal or a code with no name usually has no category you can know. A missing answer is better than a wrong one.",
  ].join(" ");
}
