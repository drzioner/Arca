---
title: Debts
description: What you owe and what you're owed, with payoff dates and a simulator.
---

**Plan → Debts** keeps track of what you owe (a loan, a study debt, a payment arrangement) and what others owe you, and shows when each one is paid off.

## Add a debt

Choose **Add** on the Debts page → **A debt** (or use the **+** add menu → **Debt**). Choose **I owe** or **I am owed**, then fill in:

- **Name**, **Balance** and the date that balance is from (**Balance as of**).
- **Minimum monthly payment** and the **Annual interest rate**, if there is one.
- **Start date** and, optionally, the **Original debt amount** to see how far you've come.
- **Linked recurring bills**: the recurring payment that pays it off. Or switch on **Also create a recurring bill** to make one now.
- A note, an icon and a colour.

:::tip[Link the bill]
When you link a recurring bill, its payments count as progress on the debt, and its amount becomes the minimum payment. Type a different amount in **Minimum monthly payment** to override it.
:::

## The overview

At the top: **You owe** and **Owed to you**. Each debt shows its balance, how much of each payment goes to interest, and the month it's paid off. If a payment doesn't even cover the interest, Arca says **Never at this rate**.

Open a debt for its details: the linked bill, the interest in each payment, and every payment still to come. The pencil edits it.

Paid something extra, or a lump sum? Choose **Add** → **Log a payment**: it comes straight off the balance.

## Payoff timeline

The **Payoff timeline** shows when you're debt-free and when each debt is done, with the months left.

## What if I pay extra?

Slide **Extra each month** to see what paying a bit more does:

- **Sooner by**: how many months earlier you're debt-free.
- **Interest saved**.
- **Free to spend each month**: what's left for you after the extra.

The extra goes to your debts in the order of the list. Sort it to choose which one gets it first: **Highest interest first**, **Smallest balance first**, **Paid off soonest** or **Largest balance first**. The payoff dates move along as you slide.

## What will it cost me?

With the Colombian peso as your currency, **What will it cost me?** on the Debts page (and on a credit card in **Settings → Accounts**) shows what a purchase in instalments, a cash advance or a balance transfer ends up costing, next to paying in 1 instalment.

First save the card's **rates and fees** from your statement: they are different for every card, and Arca doesn't fill any in. Leave empty what you don't know; 0 means you aren't charged.

The result is an estimate:

- The monthly rate is (1 + E.A.)^(1/12) − 1, with one month of interest per instalment. Banks count the exact days.
- The instalment is equal every month, or the principal is, depending on what you choose for the card. Which one your bank uses isn't confirmed: compare it with your statement.
- Debtor's insurance, late payment interest and the 4x1000 tax are left out. The monthly card fee is shown apart.

Arca also warns when a card rate is above the **usury rate**, the legal maximum: 1.5 times the consumer rate that the Superintendencia Financiera certifies every month. The server gets that rate from [datos.gov.co](https://www.datos.gov.co/d/pare-7x5i) (CC BY-SA 4.0).

## Money owed to you

Debts others owe you, and money you advanced that's only partly paid back, are listed under **Owed to you**. Choose **Mark as settled** once it's done; any recurring payments linked to it stop from today.
