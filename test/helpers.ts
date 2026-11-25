import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zipSync } from "fflate";
import type { YnabBudget } from "../src/convert.ts";

/** Stand-in for what Actual's importer stores, in Actual's real table layout. */
export function fakeActualExport(b: YnabBudget, mutate?: (db: DatabaseSync) => void): Uint8Array {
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
