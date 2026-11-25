import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv } from "../src/csv.ts";
import { emptyConfig, findGaps, guessAccountType, summarizeAccounts, type Config } from "../src/config.ts";
import { convert, pairTransfers } from "../src/convert.ts";
import { parseBudget, parseMoney, parseTransactions } from "../src/zerozum.ts";

const TX = `﻿Date,Account,Payee,Category Group,Category,Memo,Tags,Outflow,Inflow,Cleared,Set Aside For
2024-01-02,Checking,"Shop, Inc",Lifestyle,Groceries,"line1
line2",Blue,12.50,,Reconciled,
2024-01-03,Checking,Employer,Income,Ready to Budget,,,,1000.00,Cleared,
2024-01-04,Checking,Transfer to Savings,Wealth Building,Pension,,Orange,100.00,,Uncleared,
2024-01-04,Savings,Transfer from Checking,,,,,,100.00,Uncleared,
2024-01-05,Checking,Payment to Card,Credit Card Payments,Card,,,40.00,,Cleared,
2024-01-05,Card,Payment from Checking,,,,,,40.00,Cleared,
2024-01-06,Checking,Transfer to Savings,,,,,5.00,,Cleared,
2024-01-07,Cash,Starting Balance,,,,,,0.00,Cleared,
`;
const BUDGET = `Month,Category Group,Category,Carried Over,Budgeted,Activity,Available
2024-01,,Ready to Budget,,,,0.00
2024-01,Lifestyle,Groceries,0.00,100.00,-12.50,87.50
2024-01,Income,Ready to Budget,,0.00,0.00,0.00
2024-02,Lifestyle,Groceries,87.50,100.00,0.00,187.50
`;

function config(): Config {
  return {
    ...emptyConfig(),
    accounts: { Checking: "on-budget", Savings: "tracking", Card: "on-budget", Cash: "closed" },
    tags: { Blue: null, Orange: "savings", Green: "savings" },
  };
}

test("parseCsv handles BOM, quotes, embedded newlines", () => {
  const rows = parseCsv(TX);
  assert.equal(rows.length, 8);
  assert.equal(rows[0]!["Date"], "2024-01-02");
  assert.equal(rows[0]!["Payee"], "Shop, Inc");
  assert.equal(rows[0]!["Memo"], "line1\nline2");
});

test("parseMoney returns exact integer milliunits", () => {
  assert.equal(parseMoney("184.85"), 184850);
  assert.equal(parseMoney(""), 0);
  assert.equal(parseMoney("-0.00"), 0);
  assert.equal(parseMoney("1,234.50"), 1234500);
});

test("pairTransfers links both halves and reports leftovers", () => {
  const txs = parseTransactions(TX);
  const p = pairTransfers(txs, config());
  assert.equal(p.partner.get(2), 3);
  assert.equal(p.partner.get(3), 2);
  assert.equal(p.partner.get(4), 5);
  assert.deepEqual(p.unpaired.map((t) => t.index), [6]);
});

test("convert: amounts, transfers, categories, flags, months", () => {
  const txs = parseTransactions(TX);
  const r = convert(txs, parseBudget(BUDGET), config());
  const b = r.file.data.budget;

  assert.equal(b.transactions.length, 8);
  assert.equal(b.transactions[0]!.amount, -12500);
  assert.equal(b.transactions[1]!.amount, 1000000);

  // transfer: both halves point at each other, no payee, category kept on the categorised side
  const [a, c] = [b.transactions[2]!, b.transactions[3]!];
  assert.equal(a.transfer_transaction_id, c.id);
  assert.equal(c.transfer_transaction_id, a.id);
  assert.equal(a.transfer_account_id, "a:Savings");
  assert.equal(a.payee_id, null);
  assert.equal(a.category_id, "c:Wealth Building/Pension");
  assert.equal(c.category_id, null);

  // unpaired transfer stays a normal transaction with its payee
  const lone = b.transactions[6]!;
  assert.equal(lone.transfer_transaction_id, null);
  assert.equal(lone.payee_id, "p:Transfer to Savings");
  assert.ok(r.log.some((e) => e.kind === "unpaired-transfer"));

  // tags: Blue dropped, Orange -> flag
  assert.equal(b.transactions[0]!.flag_name, null);
  assert.equal(b.transactions[2]!.flag_name, "savings");
  assert.equal(b.transactions[2]!.flag_color, "orange");

  // account flags
  const acct = Object.fromEntries(b.accounts.map((x) => [x.name, x]));
  assert.equal(acct["Savings"]!.on_budget, false);
  assert.equal(acct["Cash"]!.closed, true);
  assert.equal(acct["Checking"]!.on_budget, true);

  // months exclude income and "Ready to Budget" rows
  assert.deepEqual(b.months.map((m) => m.month), ["2024-01-01", "2024-02-01"]);
  assert.deepEqual(b.months[0]!.categories, [{ id: "c:Lifestyle/Groceries", category_group_id: "g:Lifestyle", budgeted: 100000 }]);

  // zero amount row is kept and logged
  assert.equal(b.transactions[7]!.amount, 0);
  assert.ok(r.log.some((e) => e.kind === "zero-amount"));
});

test("two tags mapped to one hashtag share a colour (no -colour suffix upstream)", () => {
  const cfg = config();
  cfg.tags = { Orange: "savings", Green: "savings" };
  const txs = parseTransactions(`Date,Account,Payee,Category Group,Category,Memo,Tags,Outflow,Inflow,Cleared
2024-01-01,Checking,A,,,,Orange,1.00,,Cleared
2024-01-02,Checking,B,,,,Green,1.00,,Cleared
`);
  const t = convert(txs, [], cfg).file.data.budget.transactions;
  assert.equal(t[0]!.flag_color, t[1]!.flag_color);
  assert.equal(t[0]!.flag_name, "savings");
});

test("findGaps and guessAccountType", () => {
  const txs = parseTransactions(TX);
  const gaps = findGaps(txs, { ...emptyConfig(), accounts: { Checking: "on-budget" }, tags: { Blue: null } });
  assert.deepEqual(gaps.accounts.sort(), ["Card", "Cash", "Savings"]);
  assert.deepEqual(gaps.tags, ["Orange"]);

  const s = summarizeAccounts(txs).find((x) => x.name === "Cash")!;
  assert.equal(guessAccountType(s, "2026-01-01"), "closed");
  assert.equal(guessAccountType(s, "2024-06-01"), "on-budget");
});
