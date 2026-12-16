# zerozum-to-actual

Moves a [zerozum](https://zerozum.app) budget into [Actual Budget](https://actualbudget.org), keeping all budget history, and checks afterwards that nothing was lost.

It turns zerozum's `budget.csv` and `transactions.csv` into the YNAB5-format JSON file that Actual's importer reads, then compares an export of the imported Actual budget with the zerozum files.

Everything runs on your computer. No file is uploaded anywhere.

## What you need

- Node.js 22.13 or newer.
- Your zerozum export: a folder with `budget.csv` and `transactions.csv`.

No install is needed:

```sh
npx zerozum-to-actual --help
```

(or `npm install -g zerozum-to-actual` and drop the `npx`.)

## 1. Convert

```sh
npx zerozum-to-actual convert /path/to/zerozum-export
```

The first run asks, for every account, whether it is **on-budget**, **tracking** (off-budget) or **closed**, and what each colour **tag** should become (a hashtag in the transaction notes, or nothing). Accounts that look closed (zero balance, quiet for a year) are confirmed in one batch. Answers are saved next to the export in `zerozum-to-actual.config.json`, so later runs do not ask again. Use `--yes` to accept every default, `--config <file>` to keep the answers elsewhere, and `--out <dir>` to choose the output folder.

Output goes to `<export>/out/`:

- `ynab5.json` – the file to import
- `conversion-log.md` – every decision: account types, tag mapping, zero-amount rows, rows dated after the last budget month, transfers that could not be paired

Every transaction is kept, including future-dated and zero-amount rows. Transfers are paired into linked transfers when both halves exist; a half with no partner stays an ordinary transaction and is listed in the log.

## 2. Import into Actual

Do this in a scratch budget first.

1. In Actual: *Budget files* > *Import file*.
2. Choose the YNAB option that takes a **JSON** file (labelled *nYNAB* in some versions, *YNAB5* in others). Not *YNAB4* and not *Actual*, which take zip files.
3. Pick `out/ynab5.json`.
4. In the new budget: *Settings* > *Export data*. This downloads a zip with `db.sqlite` in it.

## 3. Verify

```sh
npx zerozum-to-actual verify /path/to/zerozum-export /path/to/actual-export.zip
```

zerozum's numbers are a snapshot of the day it was exported (its balances and activity ignore transactions dated later). So `verify` compares as of that day, which it takes from the modification time of `budget.csv`. If you copied the files and lost that, pass `--as-of YYYY-MM-DD` with the export day. Comparing as of a later day gives harmless differences in the current month.

| Check | Rule |
|---|---|
| Accounts | same names, on-/off-budget and closed flags as the config |
| Balances | per account as of the compare date, within 0.01 |
| Transaction count | per account, exact (nothing is dropped) |
| Linked transfers | same number of linked rows as the converter paired |
| Budgeted | every category, every month, exact |
| Activity, Available | within 0.01, reported as NOTE only: Actual's rollover rules can legitimately differ |

Categories in the *Income* and *Credit Card Payments* groups are skipped: Actual models those itself. The exit code is 2 if a check fails.

## Other languages and layouts

zerozum exports are tested here only in English. The config file holds `transferPatterns`, the regexes that recognise a transfer payee (`Transfer to X`, `Payment from X`); change them if your export words transfers differently. Category groups are assumed to be called `Income` and `Credit Card Payments`, and tag names are assumed to be colours (other names get a default colour; the hashtag is still correct).

## Known limits

- The output is for Actual only. A YNAB target (per-account CSV) is not built yet.
- Split and scheduled transactions are not part of the zerozum export, so none are produced.
- Importing creates a new Actual budget. Changes you make in Actual after importing are not carried into a later import.

## Development

```sh
git clone <this repository>
cd zerozum-to-actual
npm install
npm test            # unit and end-to-end tests, run on the TypeScript sources (Node 22.18+)
npm run test:dist   # build, then run the end-to-end tests on the compiled CLI
npm run typecheck
```

The sources run directly through Node's type stripping (`node src/cli.ts`). The published package ships compiled JavaScript in `dist/`, because Node does not strip types in installed packages.

`verify` is tested against a fake Actual database in Actual's real table layout, and the end-to-end tests run the real CLI on a small fabricated export in `test/fixtures/sample-export`.

## License

[MIT](LICENSE)
