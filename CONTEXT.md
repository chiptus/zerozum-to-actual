# zerozum → Actual migration

Glossary for moving a zerozum budget into Actual Budget.

**zerozum export** — the pair of files `budget.csv` (monthly budget per category) and `transactions.csv` (every transaction). It is the only source of truth for the migration.

**On-budget account** — an account whose money is assigned to categories. In zerozum these are listed under "Budget" and "Credit".

**Tracking account** — an account whose balance is watched but whose money is not assigned to categories. Called "off-budget" in Actual.

**Closed account** — an account with no activity that is kept only so its history survives. Every account not shown in the zerozum sidebar is closed.

**Transfer** — money moving between two of the user's own accounts. Shown in the export as two rows whose payees name the other account ("Transfer to …", "Payment from …").

**Tag** — a colour label on a transaction. Red means חשבונות, orange and green mean חסכונות, yellow means subscriptions. Blue and purple carry no meaning.

**Balance as of a date** — an account's balance counting only transactions dated on or before that day. zerozum's sidebar shows the balance as of today, so future-dated transactions are excluded from it.

**Verification** — comparing the zerozum export with an Actual export of the imported budget to prove the import is faithful.
