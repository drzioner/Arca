# What money means in Arca

Which movements count as income, spent, saved or commitments, on every screen. Read this
before touching a total, an import or the pairing of transfers.

Two files hold the rule and nothing else may:

- `src/lib/money-kind.ts` says what one movement counts as (pure, no database).
- `src/lib/money-flow.ts` loads the movements of a period with that kind on each.

Home, Activity, Budget, Goals, every Insights tab and `/api/transactions/summary` call
`loadMovements` (or `getMoneyTotals`) and add up `kind`. A screen never filters
transactions by direction to make a total. `tests/lib/money-invariants.test.ts` fails when
a new file imports the report conditions to do so.

## The table

| Movement | Counts as |
|---|---|
| Salary, or any money in filed in an income category | income |
| Money in matched to a recurring income, with or without a category | income |
| Money in the bank calls a payroll or a pension (filed under Salary when it arrives) | income |
| Money in with no category | **unresolved**: shown apart, never income |
| Purchase, bill, fee, tax | spent (needs or wants, by its category) |
| Money out with no category | spent (wants) until somebody files it |
| Interest, a loan instalment, money paid back to a person | spent, under **commitments** |
| Between own accounts, a wallet top-up | nothing |
| Paying the household's own credit card | nothing: the purchases already counted |
| Principal of a cash advance, on the card and where it lands | nothing: it is borrowed |
| Fee and interest of an advance | spent |
| A loan or balance transfer paid out | nothing: it is owed |
| Into or out of savings (a savings category, or a savings or investment account) | **saved**, net |
| Somebody returning their share (`is_reimbursement`) | paid back, never income |
| Excluded from reports | nothing |

- **spent** = needs + commitments + wants. Day-to-day consumption is spent minus commitments.
- **saved** is what was put aside minus what was taken back. It is not income minus spent.
- In net shared-cost mode a shared expense counts the household's part, on every screen.
- Financial health takes reimbursements off a month's expenses in gross mode, for the
  savings rate only. That is the one deliberate difference.

## How own money is recognised

`src/lib/own-money.ts` reads the bank's words. A text only speaks about own money when
every word in it is bank vocabulary or names an own account. Any other word may be
somebody else, so the movement stays in Needs review:

| Text | Account | Read as |
|---|---|---|
| `PAGO TARJETA …`, `PAGO SUC VIRT TC …` | savings | card payment |
| `ABONO …`, `PAGO …` | card, money in | card payment |
| `AVANCE …` | card, money out | cash advance |
| `TRANSFERENCIA A NEQUI`, with an own Nequi account | savings | own accounts |
| `RECARGA DESDE BANCOLOMBIA` | wallet, money in | own accounts |
| `DESEMBOLSO CREDITO …` | savings, money in | loan received |
| `TRANSFERENCIA A NEQUI <a name or a number>` | savings | somebody else |
| `PAGO TARJETA <another issuer>` | savings | left for the owner |
| `ABONO EN CHEQUE` | savings | left for the owner |

One leg is enough: it is marked when it arrives (`importParsedRows`, used by alerts,
statements, CSV files and bank syncs). `src/lib/transfer-pairs.ts` links the two legs once
both are in, within two days. One leg must say it is own money; the other may be vague
("ABONO SUCURSAL VIRTUAL") but never name somebody else.

It needs the accounts to be right in Settings › Accounts: the card with type Credit card,
and the wallet with its bank in the name (or in the other names). An everyday
*cuenta de ahorros* must have type **Checking**: with type Savings, every transfer to or
from it counts as saved or taken from savings.

## What the owner decides

Needs review offers a category, or one of these (`src/lib/resolve-movement.ts`):

| Choice | Stored as |
|---|---|
| Between my own accounts | `is_manual_transfer` |
| Card payment | `is_manual_transfer`, `transfer_type = credit_card_payment` |
| Loan received | `is_manual_transfer`, `transfer_type = loan_received`, optional `debt_id` |
| Debt repayment | the Loans category, `budget_type_override = schulden`, optional `debt_id` |

`notes` keeps "What was it for?". `debt_id` is a record: the debt lists the money received
and the payments (`src/lib/debt-trail.ts`), and its balance doesn't change with the link.
Log a payment on the debt, or link its bill, to bring the balance down.

## The same money twice

- An alert first, the statement later: `statement-preview.ts` matches them by account,
  amount and date (two days).
- The statement first, the alert later: `recorded-alerts.ts` lets the recorded row answer
  for one alert (`alert_fingerprint`).
- A bill marked paid whose payment was recorded by hand: the alert is matched the same way.

## Bills marked paid

A mark without a movement is *unrecorded*: the money is not in spent, so Safe to spend
keeps it set aside (`budgetBills`). The app offers to record the movement
(`record-bill-payment.ts`); then it counts as spent and the reservation ends.

## Known limits

- Money back from a shop filed in a spending category still counts as income, as upstream
  does with its Refunds category. Mark it as a reimbursement to take it off the expense.
- A card payment to an issuer that has no account here is not own money: without the card's
  purchases it is the only trace of that spending.
- A cash advance taken at an ATM is borrowed cash; what the cash bought has to be typed in.

## When you change this

1. Change the table here and `money-kind.ts` together.
2. `tests/lib/golden-month.test.ts` holds one month added up by hand. If its figures change,
   recompute them by hand from the list of movements; never paste what the code returns.
3. Settings › Data health (`money-health.ts`) shows what the rule can't settle in real data.
