import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyConfig, type Config } from "../src/config.ts";
import { convert } from "../src/convert.ts";
import { fakeActualExport } from "./helpers.ts";
import { verify } from "../src/verify.ts";
import { parseBudget, parseTransactions } from "../src/zerozum.ts";

const TX = `Date,Account,Payee,Category Group,Category,Memo,Tags,Outflow,Inflow,Cleared
2024-01-02,Checking,Shop,Lifestyle,Groceries,,,12.50,,Reconciled
2024-01-03,Checking,Employer,Income,Ready to Budget,,,,1000.00,Cleared
2024-01-04,Checking,Transfer to Savings,Wealth Building,Pension,,,100.00,,Cleared
2024-01-04,Savings,Transfer from Checking,,,,,,100.00,Cleared
2024-02-10,Checking,Shop,Lifestyle,Groceries,,,30.00,,Cleared
`;
const BUDGET = `Month,Category Group,Category,Carried Over,Budgeted,Activity,Available
2024-01,Lifestyle,Groceries,0.00,100.00,-12.50,87.50
2024-01,Wealth Building,Pension,0.00,0.00,-100.00,-100.00
2024-02,Lifestyle,Groceries,87.50,0.00,-30.00,57.50
2024-02,Wealth Building,Pension,0.00,0.00,0.00,0.00
`;
const cfg: Config = { ...emptyConfig(), accounts: { Checking: "on-budget", Savings: "tracking" } };

const txs = parseTransactions(TX);
const budget = parseBudget(BUDGET);
const converted = convert(txs, budget, cfg).file.data.budget;

test("verify passes on a faithful import", () => {
  const report = verify(txs, budget, cfg, fakeActualExport(converted), "2024-03-01");
  assert.deepEqual(report.checks.filter((c) => c.status !== "pass").map((c) => `${c.name}: ${c.details.join("; ")}`), []);
  assert.equal(report.ok, true);
});

test("verify fails on a wrong balance, a missing row and a wrong budget amount", () => {
  const broken = fakeActualExport(converted, (db) => {
    db.exec("UPDATE transactions SET amount = amount + 500 WHERE id = 't:0'");
    db.exec("DELETE FROM transactions WHERE id = 't:4'");
    db.exec("UPDATE zero_budgets SET amount = 1 WHERE month = 202401");
  });
  const report = verify(txs, budget, cfg, broken, "2024-03-01");
  const failing = report.checks.filter((c) => c.status === "fail").map((c) => c.name);
  assert.equal(report.ok, false);
  assert.ok(failing.some((n) => n.startsWith("Account balances")));
  assert.ok(failing.some((n) => n.startsWith("Transaction count")));
  assert.ok(failing.some((n) => n.startsWith("Budgeted per category")));
});

test("verify as-of date excludes later transactions from balances", () => {
  const report = verify(txs, budget, cfg, fakeActualExport(converted), "2024-01-31");
  assert.equal(report.checks.find((c) => c.name.startsWith("Account balances"))!.status, "pass");
});
