# What money means in Arca

Which movements count as income, spent, saved or commitments, on every screen. Read this
before touching a total, an import or the pairing of transfers.

Two files hold the rule and nothing else may:

- `src/lib/money-kind.ts` says what one movement counts as (pure, no database).
- `src/lib/money-flow.ts` loads the movements of a period with that kind on each.

Home, Activity, Budget, Goals, every Insights tab, the category and merchant details,
Settings, `/api/transactions/summary` and `/api/merchant-stats` call `loadMovements` (or
`getMoneyTotals`) and add up `kind`. A screen never filters transactions by direction to
make a total. `tests/lib/money-invariants.test.ts` fails when a file imports the report
conditions or adds up stored transactions itself; a file that adds up something else (a
balance, a debt) is listed there with what it is.

## The table

| Movement | Counts as |
|---|---|
| Salary, or any money in filed in an income category | income |
| Money in matched to a recurring income, with or without a category | income |
| Money in the bank calls a payroll or a pension (filed under Salary when it arrives), or savings interest | income |
| Money in with no category | **unresolved**: shown apart, never income |
| Purchase, bill, fee, tax | spent (needs or wants, by its category) |
| Money out with no category | spent (wants) until somebody files it |
| Interest, a formal loan instalment (`debt_repayment`) | spent, under **commitments** |
| Money lent to someone (`loan_given`), received back (`loan_repayment_received`), borrowed (`loan_received`), or principal repaid to a person (`loan_repayment_paid`) | nothing: keeps account balances right, updates the person's pending debt in **Deudas** (`owed` / `owe`), never income or spent |
| Gift or support sent (e.g. `Other family support`, `Support for friends`, `Gifts`) | spent (needs or wants, by its category) |
| Gift or support received (`Gifts & support received`) | income (its own category, separate from salary; never salary-like for ratios or `funds_month`) |
| Cash withdrawal moved to a cash account (`cash_withdrawal`) | nothing: moves from bank to the `cash` account; what the cash buys is recorded as normal spending |
| Cash withdrawal given a category or split | spent (in its chosen category or categories) |
| Between own accounts, a wallet top-up | nothing |
| Paying the household's own credit card | nothing: the purchases already counted |
| Principal of a cash advance, on the card and where it lands | nothing: it is borrowed |
| Fee and interest of an advance | spent |
| A loan or balance transfer paid out | nothing: it is owed |
| Into or out of savings (a savings category, or an account marked as one money is set aside in) | **saved**, net |
| Somebody returning their share (`is_reimbursement`) | paid back, never income |
| Excluded from reports | nothing |

- **spent** = needs + commitments + wants. Day-to-day consumption is spent minus commitments.
- **saved** is what was put aside minus what was taken back ("Apartado" / "Set aside"). It is not income minus spent.
- In net shared-cost mode a shared expense counts the household's part, on every screen.
- Financial health takes reimbursements off a month's expenses in gross mode, for the
  savings rate only. That is the one deliberate difference.
- Financial health's budget adherence honours the `budget_recurring_mode` setting
  (`exclude` leaves recurring-matched expenses out of `variableSpend`), and its debt
  ratio deduplicates card-linked debts with `cardDebtsOnce`, matching Plan › Debts.
- The monthly AI review computes `savingsRatePct` as `(income - spending) / income`
  (matching Health) and exposes money moved to savings separately as `setAside`.

## How own money is recognised

**In doubt, never hide money.** A row is own money only on evidence that both ends are the
household's; otherwise it counts, or waits in Needs review.

`src/lib/own-money.ts` reads the bank's words. A text only speaks about own money when
every word in it is bank vocabulary or names an own account of the kind the move needs (a
card for a card payment, any other account for a transfer), and every number in it is an
own account's or card's, whole or by its last digits, however it is separated or masked.
Anything else may be somebody else:

| Text | Account | Read as |
|---|---|---|
| `PAGO TARJETA …`, `PAGO SUC VIRT TC …` | savings | card payment |
| `ABONO …`, `PAGO …` | card, money in | card payment |
| `AVANCE …` | card, money out | cash advance |
| `ABONO COMPRA DE CARTERA` | card, money in | loan received: another lender paid it off |
| `TRANSFERENCIA A NEQUI`, with an own Nequi account | savings | own accounts |
| `RECARGA DESDE BANCOLOMBIA` | wallet, money in | unresolved until matched (±10 min with times, ±1 day date-only, 1-to-1) to a Bancolombia outgoing movement (by name or evidenced savings/checking account) or decided by the owner; never inherits decisions via learning, rules or merchant assignment |
| Outgoing move named like the account holder | wallet, money out | neutral (neither spending nor income) until matched (±10 min with times, ±1 day date-only, 1-to-1) or decided by the owner in Needs review; never inherits decisions via learning, rules or merchant assignment |
| `DESEMBOLSO CREDITO …` | savings, money in | loan received |
| `TRANSFERENCIA A NEQUI <a name or a number>` | savings | somebody else |
| `PAGO A NEQUI …`, `QR NEQUI <shop>`, `COMPRA …` | savings | spent: paying is not moving |
| `PAGO TARJETA <another issuer, or other digits>` | savings | left for the owner |
| `RECARGA`, or `RECARGA DESDE <another bank>` | wallet, money in | left for the owner |
| `ABONO <a shop>`, `PAGO*<a shop>` | card, money in | a refund, left for the owner |
| `PAGO*<a shop>`, `AVANCES <a shop>` | card, money out | spent |
| `ABONO EN CHEQUE` | savings | left for the owner |

The bank's own counter account outranks the text, in both directions. A stored row that
only contains an own account's name (`isInternalTransferExpr`) asks the same file, through
the SQLite function `denies_own_money` (`own-money-sql.ts`); texts of banks elsewhere keep
the plain name match.

An account is named by its whole name, as whole words ("Trade Republic" and "TradeRepublic",
never "Visa" inside "TELEVISA"). A name made only of words every bank uses or of a card
network ("Visa", "Ahorros") names nothing; a card payment or a move is then read by the
table above. A fee, insurance, interest or money given back ("CUOTA DE MANEJO", "SEGURO",
"DEVOLUCION") is never own money, whatever account it names.

One leg is enough: it is marked when it arrives (`importParsedRows`, used by alerts,
statements, CSV files and bank syncs). `src/lib/transfer-pairs.ts` links the two legs once
both are in, within two days. One leg must say it is own money; the other may be vague
("ABONO SUCURSAL VIRTUAL") but never name somebody else. A leg already stored as own money
is read by what it is stored as. Rows the owner decided about never pair
(`undecided-rows.ts`): filed by hand, paid back, left out, split, a goal's, a debt's or a
recurring income's.

When the owner picks the other account for a one-leg card payment or own-account transfer
(Needs review or the detail panel), an unpaired real leg already on that account is paired
with it only when it names the source account as its counter account or is uncategorised
and not manually categorised, within the same two-day window as the automatic pairer; a
category or merchant the owner set is never cleared. Otherwise a generated counterpart
(`source = 'manual_counterpart'`) moves that account's balance and is paired with the
original. When the bank's real leg later arrives
by alert, CSV or statement, it replaces the generated counterpart and pairs with the
original, so the move is counted once; statement matching never matches a generated
counterpart. "Not a transfer" and deleting the leg remove the counterpart.

Rows stored before 1.17 are read again once at boot, before the pairing pass, and logged
as one change. Undoing it holds: later starts and imports skip those rows. Only asking for it
in Settings › Data health takes them up again.

It needs the accounts to be right in Settings › Accounts: the card with type Credit card
and its bank or last digits, and the wallet with its bank in the name (or in the other
names).

## What counts as setting money aside

A savings category, an account kept by hand of type savings or investments, and an
imported account marked for it (`banks.transfer_kind`, "Money in here is set aside" in the
account's dialog). The type Savings by itself says nothing: the Colombian everyday account
is a *cuenta de ahorros*, so an unmarked one works like a checking account in transfers,
Upcoming, recorded bills and the emergency fund.

## Expenses Arca links to a debt by itself

`src/lib/debt-auto-tag.ts` sets `debt_id` on an expense (ingest, import, bank sync, manual
entry) only when there is no doubt: the amount is that debt's instalment (±1), the date is
up to 20 days before its due date, the description carries a distinctive word of the debt's
name, no other debt qualifies, the debt has no linked bill and an instalment up to that one
has no payment yet. It is then a Debt repayment as below (a category the owner chose is
kept). The same rule ran once over the movements stored before it, never in a closed month;
a link the owner removes (movement detail, "Debt") is not put back.

## What the owner decides

Needs review, grouped recipient decisions and the detail panel offer plain-language choices adapted to the movement's direction (`src/lib/resolve-movement.ts`):

| Choice | Stored as | Effect |
|---|---|---|
| Gasto / Ingreso | category (`notTransfer = true`, `isManualTransfer = false`) | Normal spending or income |
| Regalo o apoyo a alguien | gift/family/friends category (`notTransfer = true`) | Spending in that category; group decisions may remember it per recipient (`merchants.defaultCategoryId`) |
| Me lo regalaron o enviaron | `Gifts & support received` (`notTransfer = true`) | Income separate from salary; never salary-like; group decisions may remember it per recipient |
| Se lo presté a alguien | `is_manual_transfer = true`, `transfer_type = loan_given`, `debt_id` (`direction = 'owed'`) | Never spending or income; creates/updates the person's **Me deben** debt and history; never remembered per recipient |
| Me devolvieron un préstamo | `is_manual_transfer = true`, `transfer_type = loan_repayment_received`, `debt_id` (`direction = 'owed'`) | Never income; reduces the person's **Me deben** debt and adds to history; never remembered per recipient |
| Me prestaron | `is_manual_transfer = true`, `transfer_type = loan_received`, `debt_id` (`direction = 'owe'`) | Never income; creates/updates the person's **Debo** debt and history; never remembered per recipient |
| Estoy pagando lo que debía | `is_manual_transfer = true`, `transfer_type = loan_repayment_paid`, `debt_id` (`direction = 'owe'`) | Never spending; reduces the person's **Debo** debt and adds to history; never remembered per recipient |
| Me devolvieron su parte de un gasto | `is_reimbursement = true`, `notTransfer = true` | Paid back, never income |
| Solo cambió de cuenta | `is_manual_transfer = true` (or `credit_card_payment` when the other account is a credit card) | Neither income nor spending; optional paired counterpart |
| Lo tengo en efectivo (cash withdrawals) | `is_manual_transfer = true`, `transfer_type = cash_withdrawal`, paired to a `cash` account (created in one tap if missing) | Neither income nor spending until purchases from the cash account are recorded |
| Debt repayment (`debt_repayment`, formal instalments) | the Loans category, `budget_type_override = schulden`, optional `debt_id` | Spending under commitments (unchanged for existing bank/card instalments) |

`notes` keeps "What was it for?". A group decision (Needs review, "By recipient") applies the
same choice to every movement of the group; a group only holds one direction. A gift or
support group may remember the recipient, and only when the switch is turned on (off by
default: the next transfer to the same person may be a loan). Single decisions and loans
never remember.

### Money with a person

Lending or borrowing picks the person's entry in **Deudas** by name, or creates it with just
that name (`debts.from_movements = 1`). The figures are derived from the linked movements
every time (`src/lib/personal-loans.ts`) and nothing is written onto the debt row, so changing
or reverting a movement undoes its effect:

- pending = what was lent or borrowed − what was paid back, never below zero. An entry made
  from movements gives the same figure whatever order they are filed in; money paid back
  before the loan is filed reads as returned until the loan is filed;
- a balance typed by hand holds everything up to its own date: a movement lent or borrowed on
  or before that day doesn't add to it, and a repayment dated before it doesn't lower it.
  Both still show in the debt's history. Debts with no such movement are untouched;
- settling an entry, or typing a balance on it, turns it into an ordinary debt;
- an entry made from movements that holds nothing any more (they were reverted or filed as
  something else) is removed;
- a repayment linked to a debt that also has a recurring bill counts once.

Account balances only follow the movements. Net worth adds what is owed to the household and
takes away what it owes, so lending and borrowing leave it unchanged; past points count each
loan from its date.

### Cash withdrawals

A withdrawal is recognised by the words banks use (`isCashWithdrawalText`). "En qué lo gasté"
files a category, or splits it, and it counts as spending. "Lo tengo en efectivo" moves it to a
cash account (the household's first one, else a new "Efectivo" created in one tap, starting at
zero): neither spending nor income, and what the cash buys is recorded from that account.

### Undo

Any movement marked internal (including a cash withdrawal moved between accounts) is reverted
from the movement detail ("No fue entre mis cuentas", or "Cambiar qué fue" for a loan): it
clears `is_manual_transfer`, `transfer_type` and `debt_id`, sets `notTransfer = true`, breaks
any transfer pair, deletes a generated counterpart (also when reverted from the counterpart
itself), and the movement waits for a category again. A closed month refuses it.

**Libre**, **Budgets**, **Reports** and **By person** read `loadMovements` / `getMoneyTotals`
(`src/lib/money-flow.ts`). Gifts sent count in their spending category and can carry a "For"
tag; gifts received are income that is not salary; loans, repayments and cash-account moves are
neither spending nor income and cannot be tagged. **Libre** still moves by what really left or
reached the accounts.

## A foreign-currency alert (USD into COP)

A USD bank alert arriving at a COP household is the one accepted foreign pair
(`POST /api/ingest`). It is converted at the official Colombian TRM for the alert's
date from datos.gov.co (`src/lib/fx-trm.ts`): the query sends only the date, the
rate in force is the one whose `vigenciadesde`–`vigenciahasta` range covers that
date (weekends and holidays are covered by the range), rates are cached per date,
and the fetch has a timeout. The movement stores COP in `amount` and keeps
`original_amount`, `original_currency`, `fx_rate` and `fx_rate_date`; the detail
panel shows the conversion, marked as an estimate until a statement amount replaces
it. If the rate cannot be obtained, nothing
is stored and the alert is rejected `503 {reason: "fx_rate_unavailable"}` (a
distinct, retryable reason) so the ingest service keeps it pending — never a
guessed rate. A statement row for the same purchase carries the bank's own COP
amount, slightly different: statement matching claims the FX row by card account,
name and date within 5 % (only rows with an original currency, one-to-one), and
then takes the statement's COP amount. When the statement came first, the alert claims
its row instead (same account, ±2 days, ±5 %, compatible name), leaving the amount.

## The same money twice

- An alert first, the statement later: `statement-preview.ts` matches them by account,
  amount and date (two days).
- The statement first, the alert later: `recorded-alerts.ts` lets the recorded row answer
  for one alert (`alert_fingerprint`).
- A bill marked paid whose payment was recorded by hand: the alert or the statement's row
  is matched by its bill or its name within five days, or by date alone within two
  (`billAnswers`). When no account was known it can be on any, and the row gets it.

## Bills marked paid

A mark without a movement is *unrecorded*: the money is not in spent, so Safe to spend
keeps it set aside (`budgetBills`). The app offers to record the movement
(`record-bill-payment.ts`); then it counts as spent and the reservation ends.

## What an account holds

`src/lib/account-balances.ts` is the one rule (`signedFlow`): the balance the owner set,
plus every movement since, with the amount the bank moved; money in adds, everything else
subtracts. A corrected amount ("Your share") counts in reports and budgets only: what was
paid left the account, and a share paid back arrives as its own movement.
`tests/lib/screens-agree.test.ts` holds net worth, the accounts page, Home, the forecast
and Upcoming to the same figures.

An account may carry an optional **holder** (`banks.holder_user_id`: one household
member, or NULL for a joint account). It is shown as a small label in the accounts list
and the month-close reconciliation cards and is purely informative: it changes no
balance, filter or permission.

The forecast starts from the balance as of today; a movement booked for a later day counts
once, on that day.

| Question | Answer |
|---|---|
| Set on a day that already had movements | They are in the balance ("includes that day", the default). One recorded afterwards for the same day is new money, except a statement's |
| Set as read before that day's movements | All of that day's count |
| Never set | The movements added up, marked as such. The forecast judges nothing (no warning, no shortfall date) while any bank account is like that |
| A credit card | What is owed is typed and shown as a positive number and stored below zero. Net worth shows it as a debt |
| A card's debt also in Plan › Debts | Counted once (`card-debts.ts`): from the card account while its balance is set, else from the debt. Tied by the debt's card field or the card's last four digits, or by name when the debt says it is a card ("Tarjeta …", "TC …", "Visa …"): "Crédito <bank>" is a loan of its own |
| A paid-off debt on a card with no set balance | What the card's movements owe still counts |
| A goal | Its money is in an account: net worth adds nothing for it |
| The bank's own figure | A statement's closing balance or total to pay, or an alert's `balance`, is compared (`reported-balances.ts`), never used as the balance. Per day a statement's replaces any alert's, a later alert's replaces an earlier one's, and an alert that records nothing gives none |

A screen takes a money threshold from `src/lib/money-scale.ts`, which scales an amount
written in euros to the household's currency.

A recurring income without a match pattern takes money in of about its amount (5 %) within
five days of a due date, only when one movement and one date fit (`bill-match.ts`,
`arrived-income.ts`). An import links it once all its rows are in, and never to an expected
payback or to a debt somebody owes the household.

## Payslips register the salary

A payroll statement (desprendible) saved in "Mi nómina" is a record of what the print
says; budget and report totals read the movements, never the payslips. Since 1.22.0 one
thing writes movements: saving a **salary** payslip can register the income for its net
amount (Salary category, the salary recurring item, the salary account, the funds month
the rule above computes), or LINK the movement that already recorded the same net amount
on the chosen salary account with salary evidence, from 10 days before the period's end
through 7 days after it and within one currency unit (near matches within 1% are shown
for confirmation, never picked automatically; never a second row for the same money.
Alerts and statements that arrive after the payslip still recognise its created
movement, even without an account, and never count the salary twice. A prima, cesantías
or another payment type stays a record only. The details (window, tolerance, pay date,
deletion rule, upgrade order) live in `docs/payslips.md`; the money rule is this
paragraph.

## Which instalment a payment settles

One pure rule (`src/lib/debt-month-paid.ts`, `debtSettlements`) decides it for every
screen (Debts, Upcoming, Forecast, Home, Libre hasta el próximo pago): Upcoming, Forecast,
Home and free-money read `getBillStatuses`, and Plan › Debts reads `debtMonthPaid` with the
same function.

- A movement tagged with the debt settles the **oldest unpaid instalment** up to the one
  its date points to: the next due date when it falls within 20 days before it, else the
  month of its own date. Instalments start at `firstPaymentMonth` (when tracking began);
  without one, the balance already assumed earlier months were paid, so tracking starts at
  the earliest mark or tagged movement. An overdue one is always paid before the next one,
  and only the payments left after that settle the next instalment one by one. A payment
  once everything up to its month is settled is an extra and pays no new instalment.
- A "minimum" mark logged on the debt (or anything logged on an irregular debt) settles
  its own month. A movement in a manually marked month is its evidence, not a new
  instalment.
- Callers load the whole history of the debt's tagged expenses and marks (not just the
  visible period), or an overdue instalment would look unpaid to the allocator.

## Debts: principal, term, charges and today's estimate

A debt's balance in net worth, totals, forecasts and the accounts' card-debt rule is the
principal (`currentBalance`, computed by `app/debts/debt-shared.ts`). The detail sheet
also shows **Saldo a hoy (estimado)**: principal plus interest accrued since the last
payment date (or the balance/disbursement date) at a simple daily rate derived from the
effective annual rate:

- `EA = (1 + nominal/12)^12 - 1`, `daily = (1 + EA)^(1/365) - 1`
- `accrued = principal × daily × days`, `estimated balance = principal + accrued`

It is clearly labelled as an estimate and is never added to net worth, totals or the
forecast.

- **Term:** `term_months` (or `end_month` for rows from before it) is respected by months
  remaining, payoff date, schedule, forecast, simulator and the payment notice. The last
  instalment absorbs the rounding remainder.
- **Insurance and other charges:** `monthly_charges` is a fixed part of the monthly
  payment. Only `payment − charges` services interest and principal; charges never lower
  the balance. A payment that does not cover the interest never clears the debt, term or
  not, and an elapsed term with a balance left falls back to normal amortisation. A debt
  with 0 charges and no term keeps the old maths.
- **Bank reconciliation:** `reported_payment` is the bank's own "pago total", shown beside
  the computed instalment for comparison only; it never drives a calculation.
- **Documents:** files live in `<data dir>/debt-documents/` next to receipts, with only
  metadata in `debt_documents`. They are served behind authentication. The app's SQLite
  backup copies only the database, so as with receipts, back up the whole `/data` folder
  to include them.

## Income ratios need a salary-like month

Health and Trends divide by income for the savings rate, the recurring and debt shares,
the plan split and income stability. A month's small interest, refund or one-off transfer
is not a salary: a month without a **salary-like income** is not enough data ("aún sin
datos") for those ratios, never a tiny denominator. The one rule lives in
`src/lib/income-basis.ts`: an income movement is salary-like when it is filed in a
Salary or Benefits category, matched to a recurring income (not a repayment or a
reimbursement), or named like a salary, payroll or pension in its category or bank text.
Ratios use only the months with one; savings cover (months of expenses) still uses every
active month, since it doesn't divide by income. Home, Activity and Budget totals keep
counting every month as they always did.

## When the salary is available (funds month)

The salary is paid in the last days of the month and is the money available for the NEXT
month. The screens say so, and the totals put it there.

- `transactions.funds_month` (YYYY-MM) holds the month the money counts in. Income uses
  it (automatically or by hand); a spending expense can also get one **by hand**
  (`funds_month_manual = 1`, "Cuenta en") so, for example, a 30 December supermarket
  purchase can count in January's budget and spending totals while its real `date`
  stays 30 December for balances, reconciliations, statements and pairing. Automatic
  recalculation never moves an expense, and internal transfers, reimbursements and
  savings never use a funds month. Every other movement counts by its real `date`, and
  so do balances, cash-flow, forecast and reconciliation. The rule lives in
  `src/lib/funding-month.ts` (pure part in `funding-month-rule.ts`); the reading in
  `money-flow.ts` is the one shared source.
- A NULL funds month reads as the month of `date`. Income that funds its own month
  stays NULL too, so changing the financial-month start day never rewrites stored
  values. Rows dated before `income_funding_since` also stay NULL: the setting is
  stored once, the first time the funds-month migration runs (the first day of that
  month), and the AUTOMATIC rule never applies to a row dated before it — history never
  moves, however often rules, imports or recurring items are edited. A manual value
  still works on any row, old ones included.
- Automatic rule, only for a salary or benefit (category configKey Salary or Benefits,
  own or the linked recurring item's): when the date falls in the last
  `income_funding_days` calendar days of the month (Settings › Financial month, default
  5, 0 off, range 0..10) the money funds the next month. A window that begins on a
  Saturday or Sunday starts the Friday before (`income_funding_weekend_rollback`).
  Other income funds its own month. Saving either setting recalculates everything, so
  turning the rule off brings the automatic rows back to their date's month.
- Per recurring income item: automatic / same month / next month (the item's
  `funding_mode`), because two people can be paid on different schedules. An explicit
  choice wins over the window and applies to the movements linked to the item.
- Per movement: "Disponible en" (income) or "Cuenta en" (a spending expense) in the
  detail panel, and the add form for income, shows the month it counts in — automatic
  ones too, with an "automatic" note — and can override it; a manual value
  (`funds_month_manual`) is never recalculated, "back to automatic" recalculates. A
  hand-picked month goes in the change log, so the undo puts the previous month back.
  A savings expense shows neither: its money is set aside, not spent.
- One recalculation (`recalculateAllIncomeFundsMonths`) covers every automatic row, is
  idempotent, and runs after every write that can change a category, a recurring link,
  a direction or the rule: the rule passes, the category rules (create, delete, revert),
  a merchant's default category, accepting recurring suggestions, the recurring bank
  patterns, deleting a category, the undo of the change log, the imports and the e-mail
  ingest, the transaction and recurring writes, and the two funding settings. A row
  that stops being income or spending clears both fields, and marking a row as a
  reimbursement or internal transfer clears them too.
- Reading: an income row, or a spending expense with a hand-picked budget month, counts
  in the period that contains the 1st of its funds month, consistent with how Budget
  labels periods (`financialMonthForDate`). The day it counts on for period selection
  (`fundsPeriodDate`) is the row's real date when that date already lies inside that
  period — an own-month pick keeps its day — and the funding month's 1st otherwise. So
  a stored funds month maps into a financial period and is never rewritten when the
  start-day setting changes. Rows received in a period but funding another one stay
  visible with an "In January" / "Cuenta en enero" label (Activity's list loads them on
  purpose; totals leave them out).
- The activity list shows exactly the rows whose real date is in the range, plus the
  income rows and hand-filed spending expenses whose effective period date is in it
  (`rowCountsInPeriod`; the SQL fetch takes the funds months one calendar month either
  side and the exact date narrows them). An expense uses a stored funds month only when
  it was picked by hand (`funds_month_manual`); a missing flag is not a hand-pick, so a
  stale stored month never moves spending. With a start day other than 1 a row of the
  previous period never leaks in.
- Period totals (income per month) keep the funding month. The day-by-day charts are
  cash: Home's money flow curve and Insights' daily income place income on the day it
  really arrived, even when its money counts in another month — a salary that funds
  January shows in no January day when January starts on the 1st. Home's month bars,
  the trends, health and the category details keep the funding month. The category
  detail's cumulative curve puts an income row on its real date when that day is inside
  the period, else on its funding month's 1st, so the curve still adds up to the total.
- The API takes the funds month for income and spending expenses, as a pair: a non-null
  `funds_month` needs `funds_month_manual` true and the other way round, or it answers
  400. An expense without the manual flag, an internal transfer, a reimbursement and a
  savings expense (money set aside, not spent) are refused 400; changing a row to a
  transfer or reimbursement clears both fields, and so does moving an expense into a
  savings category (that change goes in the log, so the undo puts the month back). A
  bulk update (a list of ids) refuses a funds month: it is one row at a time, because
  the per-row rules can't be checked for a whole selection at once. A PATCH answers with
  the stored, recalculated row.
- An expected salary that has not arrived (an unpaid occurrence of an income recurring
  item) is pending, not yet available, and is never added to any total; the Budget
  page's next-income tile says so. Reuse the existing bill matching for what arrived.
  The payday notification finds the linked salary by its funds month and reports the
  day it really arrived.

## Libre hasta el próximo pago (Inicio)

Una sola cifra y una sola regla (`src/lib/free-money.ts` lee, `src/lib/free-money-calc.ts`
calcula):

- **Ciclo:** `[último pago, próximo pago)`. El próximo pago es la próxima ocurrencia de
  ingreso sin pagar de la categoría Salary (o de cualquier ingreso si no hay ninguna en
  Salary), la misma regla que la cuenta atrás de Inicio; un sueldo atrasado hasta 10 días y
  sin llegar se espera con fecha efectiva mañana, sin saltar al mes siguiente. El último
  pago es el último movimiento de ingreso de la categoría Salary que llegó (con su
  `funds_month`, incluidas las que financian el mes siguiente); sin movimiento, la última
  ocurrencia salarial anterior al próximo pago. El gasto de hoy cuenta en el ciclo aunque
  hoy sea el día de pago y el sueldo no haya llegado. Sin saldo inicial en todas las
  cuentas (`hasStartingBalance` falso) no hay cifra.
- **En cuentas:** el saldo de hoy de todas las cuentas, tarjetas incluidas, tal como lo
  calcula la proyección (`getCashFlowForecast().current`).
- **Recibos antes del pago:** los eventos de la proyección (`events`) con importe negativo,
  fecha anterior al próximo pago y que mueven el saldo (`affectsBalance` no es falso); más
  los recibos sin pagar vencidos hoy o atrasados dentro del ciclo; y los marcados pagados
  sin movimiento solo si su fecha es igual o posterior a la última fecha en que se fijó o
  concilió un saldo (si el saldo se puso después, el dinero ya salió y reservarlo lo
  restaría dos veces). Cada recibo lleva su `categoryId` (las cuotas de préstamos sin
  recibo enlazado, el de la categoría Loans); los pagos de tarjeta no cuentan. Inicio
  muestra todo junto en una sola línea de recibos.
- **Presupuesto por categoría:** el límite es el del mes financiero al que va el último
  sueldo (regla de `funds_month`: objetivo de ese mes si existe, si no el predeterminado).
  El gasto de la categoría es el del ciclo, con las mismas reglas de importe efectivo que
  la pantalla de Presupuesto (repartos, coste compartido, modo de recibos recurrentes y
  suma de subcategorías sin presupuesto propio).
- `left = max(0, límite − gastado en el ciclo)`. Cuando los recibos recurrentes cuentan
  en la categoría, reserva `max(left, recibos pendientes)`, nunca la suma: los recibos ya
  están restados una vez en la lista y la categoría solo añade lo que queda por encima de
  ellos. Cuando no cuentan en esa categoría (modo de recibos en `exclude`), reserva
  `left + recibos pendientes`: su límite entero queda libre además de los recibos.
- `libre = cuentas − recibos antes del pago − Σ max(0, left − recibos pendientes de la
  categoría) − reserva del plan de pago`. Puede ser negativo: Inicio muestra «Te faltan X».
  Sin próximo pago conocido no hay cifra y Inicio queda como estaba.
- **Plan del día de pago (`payday_plans`, `/payday`):** un plan confirmado por ciclo (clave
  `cycle_since`, la fecha en que llegó el sueldo). El ciclo activo se busca por el plan cuyo
  `[cycle_since, cycle_until)` contiene hoy, de modo que un segundo sueldo o bono a mitad de
  ciclo no mueve el inicio ni oculta el plan; la invitación en Inicio exige un sueldo del
  ciclo actual (no cualquier sueldo del último año). Solo guarda el aporte planeado al colchón
  de emergencia y el abono extra opcional a una deuda; los límites por categoría viven en
  `budget_targets` (un presupuesto `0` en «Solo este ciclo» sí se guarda como fila del mes
  para que no vuelva al valor predeterminado; en «Todos los meses» solo se guardan las
  categorías editadas).
  - **Reserva y liberación (sin resta doble):**
    - **Colchón:** mientras el dinero siga dentro de una cuenta contada por `accounts`, Libre
      sigue excluyéndolo: suma el aporte pendiente del ciclo (`max(0, colchón planeado − colchón
      hecho)`) más el saldo de la meta de emergencia construido mediante planes del día de pago
      (incluidos ciclos anteriores, deduplicando parejas de transferencia). Solo deja de
      reservarse cuando el dinero sale de las cuentas contadas (por ejemplo a una cuenta
      externa o salida sin pareja desde una cuenta de ahorro) o el usuario lo retira de la meta.
      Los recibos de ahorro recurrentes (`recurring_item_id` no nulo) ya están restados en
      recibos y nunca liberan el colchón planeado.
    - **Abono extra de deuda:** solo los **movimientos bancarios reales** del ciclo fuera de la
      cuota regular liberan la reserva (`extraDebtDone`). En deudas con recibo vinculado, los
      gastos etiquetados sin `recurring_item_id`; en deudas sin recibo, se carga el historial
      completo de la deuda y se usa la misma regla `debtSettlements` (`classifyDebtSettlements`),
      de modo que una cuota pagada antes del ciclo o una cuota vencida se clasifican igual que
      en Deudas y Por venir. Un abono anotado en `debt_payments` (`kind = 'extra'`) sin
      movimiento bancario no baja `accounts` y por tanto mantiene la reserva, avisando al
      usuario que registre el movimiento.
    - **Previsualización y recibos:** `/payday` lista exactamente los mismos `billItems` que
      `free-money.ts` suma en `bills` (incluidos gastos futuros ya registrados), precarga los
      montos ya hechos/retenidos aunque aún no exista plan guardado para que la vista previa
      coincida con lo guardado, y usa el mismo modo de `rollover` en base y escenario al
      simular intereses ahorrados.
    - **Faltante y palancas:** si Libre antes de extras es `<= 0`, las sugerencias no editadas
      de colchón y abono extra pasan a `0`, y guardar no permite mantener extras si Libre queda
      negativo (sí permite guardar solo ajustes de presupuesto con extras en `0`). Las palancas
      promedian únicamente los meses con datos, excluyen esenciales (arriendo/vivienda, apoyo
      familiar, préstamos y categorías con recibos recurrentes) y calculan lo liberado con
      `computeFreeBreakdown`.
  - **Sin planes guardados:** `reserva = 0`, todas las cifras quedan idénticas a antes.
  - Confirmar o quitar un plan nunca mueve dinero ni crea movimientos ni metas automáticas.
- El editor «Editar todos» de Plan › Presupuesto reutiliza esta misma función
  (`computeFreeBreakdown`) con los límites en borrador y la misma reserva del plan para
  mostrar el total y el libre en vivo; guarda en `budget_targets` (año 0, mes 0) mediante
  `saveAllCategoryBudgetsAction`, que exige sesión y registra el cambio en el registro de
  actividades (deshacible). Los promedios son de los tres meses financieros anteriores,
  con el gasto de `getBudgetOverview`.

## Cierre de mes y mes bloqueado

"Cierre de mes" trabaja sobre un **mes financiero** con el rango real de
`financialMonthRangeByMonth` (el día de inicio puede no ser el 1). Cerrar un mes guarda
`month_closures` con quién, cuándo, su rango `period_from`–`period_to` y una foto JSON de
ingresos, gastos y saldo por cuenta al final del periodo. Los ingresos y gastos salen de
`getMoneyTotals` (la regla de arriba) y los saldos por cuenta de `getBalanceOn` (la
misma regla de saldos). Si los totales en vivo dejan de coincidir con la foto (por
ejemplo un cambio de tipo de categoría o de saldo inicial), la página lo dice. Un mes
cuyo `period_to` es hoy o posterior todavía no ha terminado: `closeMonth` devuelve
`month_not_ended` (la API responde 409 con `closesFrom`) y la página desactiva «Cerrar
mes» con el aviso «Podrás cerrarlo cuando termine, desde el `<date>`»; la conciliación
por cuenta sigue disponible. Reabrir borra la fila y deja un asiento `monthReopened` en
el registro de cambios.

El candado vive en la base: los disparadores de `src/lib/month-lock-sql.ts` leen los
rangos cerrados y rechazan con el mensaje `month_closed`:

- `INSERT` y `DELETE` de `transactions` dentro de un rango cerrado;
- `UPDATE` de `transactions` cuando `date`, `amount`, `direction`, `account` o
  `category_id` cambian de valor (`IS NOT NEW`), o cuando la fila entra o sale de un
  rango cerrado;
- cualquier `INSERT`, `UPDATE` o `DELETE` en `transaction_splits` de un movimiento
  cerrado.

Los campos derivados o automáticos (`notes`, comercio, enlace recurrente, alertas,
`funds_month`, `transfer_pair_id`, etc.) siguen abiertos, y las migraciones y rellenos
de arranque se ejecutan antes de crear los disparadores para que una base antigua con
un mes cerrado pueda arrancar. Las rutas de API y acciones del servidor que chocan con
el candado contestan `409` con `{ "error": "month_closed" }`; las importaciones omiten
las filas bloqueadas y las cuentan en `locked`; `/api/ingest` responde `rejected` con
motivo `month_closed` para que la alerta siga pendiente.

La **conciliación por cuenta** (`account_reconciliations`) guarda cuenta, fecha, saldo
del banco, saldo de Arca en esa fecha, usuario y creación. El saldo del banco se pide
como lo muestra el banco; en una tarjeta de crédito se pide lo que se debe y se guarda
negativo con `ledgerBalance`. La diferencia es `bank_balance - app_balance` (ambos con
signo), y los movimientos listados son los de la cuenta desde la reconciliación
anterior cuando la diferencia no es cero. Guardar una conciliación nunca crea
movimientos de ajuste ni toca saldos iniciales.

La lista de pendientes del mes usa las mismas fuentes que el resto de la app:
`getNeedsReviewTransactions`, `getUnrecordedBills`, `getBillStatuses(..., ["income"])`,
los movimientos propios importados sin pareja (`unpaired-own-money.ts`, el mismo
criterio que Datos › Salud del dinero) y los desprendibles del usuario actual: el
pendiente de nómina solo aparece si esa persona tiene algún desprendible, y nunca lee
los de otro.

## El saldo que muestra el banco (préstamos)

El cuadro de amortización da el **capital**; la app del banco muestra el «pago total» (lo que
cuesta cancelar hoy), más alto, que crece cada día y baja al pagar. El propietario puede anotar
ese valor con su fecha («Saldo según el banco», en el detalle de la deuda; tabla
`debt_bank_values`, uno por deuda y día; solo deudas que debes).

Con un valor anotado, lo que se muestra como dinero debido hoy (Deudas, la tarjeta de la deuda,
patrimonio neto e Inicio) es una estimación (`src/lib/debt-bank-value.ts`), marcada con «≈»:

`último valor + causación diaria × días − pagos desde la fecha del valor` (mínimo 0)

- **Causación diaria:** la pendiente entre los dos últimos valores, si no hubo pagos entre ellos y
  es creíble (positiva y como mucho 3 veces la de la tasa; sin tasa, como mucho 0,2 % diario). Si
  no, `capital × ((1 + E.A.)^(1/365) − 1)`.
- **Pagos:** movimientos etiquetados con la deuda o de su factura vinculada, pagos registrados en
  la deuda y marcas de «cuota pagada», cada pago una sola vez. Un pago del mismo día que el valor
  se toma como **todavía no incluido** por el banco, y la pantalla lo dice.
- **Lo que no cambia:** cuadro de cuotas, plazo, simulador, proyecciones y porcentaje pagado
  siguen con el capital. Sin valor anotado no cambia nada. El «Saldo a hoy (estimado)» sobre el
  capital deja de mostrarse cuando hay valor del banco.
- El cierre de mes no bloquea estos valores: no son movimientos.

## A card's statement

Importing a card statement stores its summary (`card_statements`, one per card and cut
date; a re-import replaces it): billed period, pay-by date, total and minimum payment,
credit limit, available, and the purchases with instalments left.

- **What to pay.** The latest statement's total payment, less the card payments dated after
  its cut date, due on its pay-by date; the minimum, less the same payments, is shown with
  it. It stands for the cycle whose statement day is within 14 days of its cut date, so the
  estimate from the balance is not listed for that cycle. Cycles without a statement keep
  the estimate. A card paid by a linked bill or by a typed debt keeps that instead.
- **Instalments to come.** For each charge billed `n` of `m` with `n < m` and a pending
  balance other than zero: its instalment value in each of the `m - n` months after the
  pay-by month. The printed value only; no interest is computed.
- **Foreign currency.** `VR MONEDA ORIG` belongs to the row before it. The same original
  amount and currency, within 2 days, matches a recorded alert whatever its name; the row
  keeps the statement's amount in pesos (not inside a closed month).

## Known limits

- An alert that arrives late, for a purchase made before a balance was read that same day,
  counts twice; the difference with the bank shows it.
- The amount of a movement typed by hand can't be edited on screen: a typing mistake is
  fixed by deleting it and adding it again.
- Going back to a version from before the goals moved to Plan › Goals counts a moved goal
  twice in that version's net worth: the old rows are kept, and the copies are there too.
  Restore the database backup taken before the upgrade, or switch the old goals off there.
- A movement dated later than today already counts in the balance on the accounts page,
  Home, net worth and Upcoming; only the forecast waits for its day.
- A recurring bill that pays a card without being a debt's (Plan › Debts) is still projected
  on top of a starting point that already owes the card.

- Money back from a shop filed in a spending category still counts as income, as upstream
  does with its Refunds category. Mark it as a reimbursement to take it off the expense.
- A card payment to an issuer that has no account here is not own money: without the card's
  purchases it is the only trace of that spending.
- A transfer to an imported account that is set aside counts as saved once its other leg
  is in; until then it is only left out of spent.
- A transfer with a reference number in its text is not taken as own: the number could be
  somebody's account. Mark it in Needs review.
- A cash advance taken at an ATM is borrowed cash; what the cash bought has to be typed in.


## Obligaciones próximas: una sola fuente

`getBillStatuses` (`src/lib/bill-status.ts`) es la lista única de obligaciones de un mes
financiero. Cada elemento lleva `source` (`recurring`, `debt` o `card`), `key`, `item`,
`recurringItemId`, `debtId`, `cardId`, importe, fecha, estado pagado/vencido y si es un
estimado. La leen Home («Próximos»/«Facturas por venir»), Actividad › Por venir (lista,
calendario y vista del mes siguiente), las facturas de Plan › Budget, Análisis ›
Proyección (30 días, 3 meses y eventos) y las notificaciones. Una pantalla no inventa
obligaciones por su cuenta.

- **Cuota de un préstamo sin recibo recurrente:** una deuda en dirección `owe`, con pago
  mensual (`minimumPayment > 0`), saldo pendiente y **sin** ningún recibo enlazado en
  `debt_recurring` aparece una vez por mes desde su primer mes de pago (sin
  `firstPaymentMonth`, desde el mes siguiente a la fecha del saldo: lo anterior ya está en
  el saldo) hasta el mes de su última cuota (`lastPaymentDate`).
  La fecha es el día de pago de la deuda con el ajuste de mes; el importe es el de la
  cuota de ese mes (la última cuota prorrateada o el capital constante según
  `debt-terms.ts`). Si ya hay un recibo recurrente enlazado, la deuda no se repite: la
  obligación es el recibo. Una sola regla (`debtMonthPaid`) dice si la cuota del mes está
  pagada, aquí y en Plan › Debts: hay una marca `debt_payments` de tipo `minimum` con fecha
  en el rango del mes financiero o un movimiento de gasto con `debt_id` que cuente en ese mes.
  Un movimiento fechado hasta 20 días antes de un vencimiento paga **esa** cuota (cuenta en la
  fecha del vencimiento y en ninguna otra); fuera de esa ventana, o en una deuda irregular,
  cuenta en su propia fecha. Un abono
  extra no paga la cuota, salvo en una deuda irregular, donde lo registrado ese mes es su
  pago. Marcada sin movimiento queda `unrecorded`: Safe to spend sigue reservando el dinero.
  En el simulador de deudas y en el plan, `unlinkedDebtMinimums` cuenta el coste de un mes
  tipo hasta el mes de la última cuota.
- **Tarjetas de crédito en Plan › Debts:** una cuenta con `cardType = 'creditcard'` y
  saldo inicial definido aparece como deuda revolvente derivada de su saldo
  (`loadDebtsData().cardDebts`), nunca como una fila nueva en `debts`: importe debido
  (`owed`), cupo, disponible, día de corte y día/fecha de pago. Su importe entra en «Tú
  debes» (`totalDebt`) y el patrimonio la cuenta una sola vez (`card-debts.ts`). No se
  pasa a `computed`, así que queda fuera de las simulaciones de amortización. Si ya
  existe una deuda escrita para esa misma tarjeta se muestra una sola vez: manda la
  cuenta mientras tenga saldo inicial.
- **Pago de tarjeta como obligación:** en cada mes financiero, en el día de pago
  (`paymentDueDay`), aparece una obligación `source = 'card'` con `estimated = true` y
  sin fila propia. Solo existe cuando el corte que cobra (el último `statementDay` anterior
  a esa fecha) ya cerró, de modo que un corte produce una sola obligación; una fecha ya
  vencida cuyo corte fue sustituido por otro más reciente no se lista, porque ese saldo va
  en el nuevo. Su importe es lo que se debía a ese corte menos los pagos de
  tarjeta registrados desde ese corte hasta hoy (movimientos de ingreso en la cuenta de
  la tarjeta que sean transferencia propia o `transfer_type = 'credit_card_payment'`),
  nunca por debajo de cero. Si el resultado es 0 la obligación no se muestra. En la
  proyección combinada de todas las cuentas el evento se lista pero no mueve la línea:
  las compras ya están restadas en el saldo de la tarjeta y pagarla solo mueve dinero de
  una cuenta corriente a la tarjeta (`affectsBalance = false`), así que no se cuentan dos
  veces. El saldo de cuentas corrientes de Por venir sí la resta. Si la tarjeta ya tiene
  un recibo recurrente enlazado que la paga, el pago derivado no se duplica. La línea de
  dinero esperado de Inicio no la incluye (las compras ya cuentan como salida) y el aviso
  `cardPaymentDue` sale solo de una obligación de tarjeta sin pagar.
- **Sueldo que llegó antes de su día:** una llegada de ingreso sin patrón reconoce su
  fecha dentro de la ventana de liquidación de su frecuencia (media frecuencia: 15 días
  para mensual, `settleWindowDays`), no solo en los 5 días de una llegada corriente. La
  ocurrencia queda `paid = true`; `isSettledEarly` la trata como historia y no como
  evento próximo, y `getRecurringNextDates` (Ajustes › Recurrente) avanza a la siguiente
  fecha sin anunciar otra vez la ya cobrada. Las notificaciones no la vuelven a anunciar.
- **Notificaciones obsoletas:** si una condición deja de cumplirse (factura pausada,
  pagada o borrada; proyección que ya no baja de la línea; consentimiento caducado, etc.),
  la notificación condicional **sin leer** se retira (`withdrawStaleNotices`). Las ya
  leídas se conservan como historial. Una proyección que sigue por debajo de la línea
  conserva el aviso de su episodio actual aunque el trabajo horario no escriba otro.
- **Recurrentes que aún no empiezan:** en la tarjeta «Recurrentes» de Proyección un
  gasto cuya fecha inicial es posterior al mes muestra su importe habitual con la nota
  «desde <fecha>» y se incluye en el total de su tipo, igual que Ajustes › Recurrente lo
  incluye en su total mensual; el plan de ese mes sigue costando 0 hasta que empieza
  (`amountFor` frente a `displayAmountFor` en `app/forecast/plan-amounts.ts`).

## When you change this

1. Change the table here and `money-kind.ts` together.
2. `tests/lib/golden-month.test.ts` holds one month added up by hand. If its figures change,
   recompute them by hand from the list of movements; never paste what the code returns.
3. Settings › Data health (`money-health.ts`) shows what the rule can't settle in real data.
4. The funds month has its own tests (`tests/lib/funding-month.test.ts`): the window's
   boundaries, the manual override, the exactly-once invariant and what every screen counts.
   Change the rule there and in `funding-month-rule.ts` together. The API's side
   (`tests/lib/transactions-funds-api.test.ts`), the year's monthly aggregates and the
   payday check-in have their own files.
5. Obligations have their own tests (`tests/lib/obligations.test.ts`,
   `card-obligation.test.ts`, `stale-notifications.test.ts`,
   `future-subscription.test.ts`): loan instalments, the derived card debt, the card
   payment estimate in combined and cash-only figures, early salary settlement, withdrawn
   notices and the future-start note. Change the rules here and in `bill-status.ts` /
   `card-obligation.ts` together.

## "For" tags

A tag says who an expense is for. It never changes a total, a budget or a balance, and only
real expenses take one (no income, refunds or internal transfers). Closed months can be
tagged. The automatic tag follows one precedence (`src/lib/spend-tag-rules.ts`):

1. a choice made by hand, including "unassigned";
2. the linked recurring item's tag;
3. the last tag chosen by hand for the same merchant;
4. the category's default tag (not for split movements);
5. the household's default tag (the first tag until someone changes it, or none).

A later, stronger rule replaces a tag that came from the category or the default. In "assign
what is missing", a choice by shop counts as made by hand (and is remembered); a choice by
category does not teach any shop.
