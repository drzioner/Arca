# Alert capture

How a bank e-mail alert becomes a transaction, both ways Arca supports: through the
add-transaction screen (a screenshot or its pasted text, read on the server) and
through an external forwarder (POST /api/ingest). Added in 1.19.0.

## On the add-transaction screen

"Capture alert" sits beside "Scan receipt" on the add-transaction screen (desktop and
phone). It takes a screenshot of the bank's e-mail (PNG, JPEG or WEBP, 10 MB at most,
one at a time) or its pasted text and answers with the fields the form pre-fills:

| Field | Where it comes from |
|---|---|
| Amount | The alert's money, parsed exactly in the format the wording uses |
| Date | The day in the alert (`dd/mm/yyyy` or `dd/mm/yy`) |
| Direction | From the wording; for other texts the user picks it |
| Merchant / person | The payer, the transfer's counterpart or the shop |
| Account | The digits the alert names ("**1234"), only when exactly one own account ends with them |
| Category | The household's Salary category when the wording is payroll |

Everything is a suggestion: the dialog shows every field for review, and "Use these
details" only fills the form. The save stays the form's own POST /api/transactions —
nothing is ever recorded by the capture itself. The screenshot is read and dropped; it
is never stored (attaching a picture as a receipt is the transaction's own flow). When
a transaction with the same amount, date and direction already exists, the dialog says
so before the user confirms.

The reading happens on the server, entirely offline:

- `POST /api/transactions/parse-alert` (`src/app/api/transactions/parse-alert/route.ts`)
  takes the image, runs OCR with **tesseract.js** (`src/lib/alert-ocr.ts`) — a
  WebAssembly Tesseract in a Node worker thread — with the Spanish and English language
  models vendored in `ocr/traineddata/`. No cloud service, no runtime download: the
  container is offline and read-only, which is why the models ship with the image
  (`next.config.ts outputFileTracingIncludes` and the `COPY` line for `ocr/` in the
  Dockerfile) and why the worker's cache is disabled (`cacheMethod: "none"`).
- The OCR text goes through `src/lib/alert-text.ts`, a pure-pattern reader. Known
  wordings are matched by their patterns (a payroll credit, a transfer in, a card
  purchase with T.Cred or T.Deb); any other text falls back to the largest labelled
  money amount, and a date only when the text shows exactly one. Amount formats differ
  between wordings and are parsed exactly (`$10,453,000.00` US-style, `COP13.000,00`
  Colombian-style). OCR noise is handled by normalising whitespace and tolerating
  small variations (accents, a lost "de", any number of masking asterisks).
- The AI receipt scan (Settings › AI, `POST /api/receipts/scan`) is untouched. Alert
  capture is a second, independent way in that needs no AI server at all.

## For alert forwarders: incomeType in POST /api/ingest

A forwarder that reads the bank's push notifications can say what an alert is:

```json
{ "account": "…", "occurredAt": "2026-12-23T17:12", "amount": 10453000,
  "currency": "COP", "direction": "income", "merchant": "ACME SAS",
  "fingerprint": "<64 hex>", "incomeType": "salary" }
```

`incomeType` is optional and today only takes `"salary"`, only together with
`direction: "income"`. Such an alert is filed under the household's Salary category —
the one with `configKey: "Salary"` — unless a category rule (or a recurring income
item) already gives it another category. That is what makes it count as income on
every screen and follow the funds-month rule like a salary added by hand
(`docs/money-semantics.md`). Learned categorisation and keyword guesses never outrank
it. Any other value, a non-string, or the field on a money-out alert is rejected the
way every invalid field is: 422 `invalid_income_type`.

## Tests

- `tests/lib/alert-text.test.ts` — the patterns and the amount/date parsing, byte for
  byte, including an OCR-noisy sample.
- `tests/lib/ingest-route.test.ts` — `incomeType`: validation, the Salary filing, and
  a household rule outranking it.
- `tests/lib/alert-ocr.test.ts` — a real OCR: the sample alert rendered to a PNG
  (`tests/fixtures/alert-sample-image.mjs`, DejaVu Sans via pureimage, both vendored)
  and read back through the same worker the app serves.
- `pnpm smoke` — proves the standalone build can actually OCR: it renders the same
  sample and posts it to the real endpoint of the read-only image.
