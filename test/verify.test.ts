import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { zipSync } from "fflate";
import { emptyConfig, type Config } from "../src/config.ts";
import { convert, type YnabBudget } from "../src/convert.ts";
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

/** Stand-in for what Actual's importer stores, in Actual's real table layout. */
function fakeActualExport(b: YnabBudget, mutate?: (db: DatabaseSync) => void): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "zz-test-"));
  const path = join(dir, "db.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER, closed INTEGER, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, acct TEXT, category TEXT, amount INTEGER, date INTEGER, isParent INTEGER DEFAULT 0, transferred_id TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER, carryover INTEGER DEFAULT 0);
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER, carryover INTEGER DEFAULT 0);
  `);
  for (const a of b.accounts) db.prepare("INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)").run(a.id, a.name, a.on_budget ? 0 : 1, a.closed ? 1 : 0);
  for (const g of b.category_groups) db.prepare("INSERT INTO category_groups (id,name) VALUES (?,?)").run(g.id, g.name);
  for (const c of b.categories) db.prepare("INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)").run(c.id, c.name, c.category_group_id);
  for (const t of b.transactions) {
    db.prepare("INSERT INTO transactions (id,acct,category,amount,date,transferred_id) VALUES (?,?,?,?,?,?)")
      .run(t.id, t.account_id, t.category_id, Math.round(t.amount / 10), Number(t.date.replaceAll("-", "")), t.transfer_transaction_id);
  }
  for (const m of b.months) for (const c of m.categories) {
    db.prepare("INSERT INTO zero_budgets (id,month,category,amount) VALUES (?,?,?,?)").run(`${m.month}|${c.id}`, Number(m.month.slice(0, 7).replace("-", "")), c.id, Math.round(c.budgeted / 10));
  }
  mutate?.(db);
  db.close();
  const bytes = zipSync({ "db.sqlite": readFileSync(path), "metadata.json": new TextEncoder().encode("{}") });
  rmSync(dir, { recursive: true, force: true });
  return bytes;
}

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
