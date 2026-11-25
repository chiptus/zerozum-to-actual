# zerozum-to-actual

Moves a [zerozum](https://zerozum.app) budget into [Actual Budget](https://actualbudget.org), keeping all budget history, and checks afterwards that nothing was lost.

It turns zerozum's `budget.csv` and `transactions.csv` into the YNAB5 JSON file that Actual's own "YNAB5" importer reads, then compares Actual's export with the zerozum files.

Needs Node 22.18 or newer (it runs the TypeScript directly).

```sh
npm install
```

## 1. Convert

```sh
node src/cli.ts convert /path/to/zerozum-export
```

The first run asks, for every account, whether it is **on-budget**, **tracking** (off-budget) or **closed**, and what each colour **tag** should become (a hashtag in the transaction notes, or nothing). Accounts that look closed (zero balance, quiet for a year) are confirmed in one batch. Answers are saved next to the export in `zerozum-to-actual.config.json`, so later runs do not ask again. Use `--yes` to accept every default.

Output goes to `<export>/out/`:

- `ynab5.json` – the file to import
- `conversion-log.md` – every decision: account types, tag mapping, zero-amount rows, rows dated after the last budget month, transfers that could not be paired

The config also holds `transferPatterns`, the regexes that recognise a transfer payee. The defaults match English zerozum (`Transfer to X`, `Payment from X`); change them for another language.

## 2. Import into Actual

Use a scratch budget first.

1. Actual: *Budget files* > *Import file* > **YNAB5**.
2. Pick `out/ynab5.json`.
3. In the new budget: *Settings* > *Export* > *Export data*. This downloads a zip containing `db.sqlite`.

## 3. Verify

```sh
node src/cli.ts verify /path/to/zerozum-export /path/to/actual-export.zip
```

zerozum's numbers are a snapshot of the day it was exported (its balances and activity ignore transactions dated later). So `verify` compares as of that day, which it takes from the modification time of `budget.csv`. If you copied the files and lost that, pass `--as-of YYYY-MM-DD` with the export day. Comparing as of a later day gives harmless differences in the current month.

| Check | Rule |
|---|---|
| Accounts | same names, on-/off-budget and closed flags as the config |
| Balances | per account as of `--as-of`, within 0.01 |
| Transaction count | per account, exact (nothing is dropped) |
| Linked transfers | same number of linked rows as the converter paired |
| Budgeted | every category, every month, exact |
| Activity, Available | within 0.01, reported as NOTE only: Actual's rollover rules can legitimately differ |

Categories in the *Income* and *Credit Card Payments* groups are skipped: Actual models those itself. Exit code is 2 if a check fails.

## Tests

```sh
npm test
npm run typecheck
```

`verify` is tested against a fake Actual database in Actual's real table layout (`test/verify.test.ts`).

## Known limits

- Output is YNAB5 JSON for Actual. A YNAB target (per-account CSV) is not built yet.
- Split transactions and scheduled transactions are not part of the zerozum export, so none are produced.
