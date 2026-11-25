import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "./csv.ts";

/** Money is kept in YNAB milliunits (1000 per currency unit) as integers. */
export type Milliunits = number;

export type Cleared = "uncleared" | "cleared" | "reconciled";

export interface Tx {
  /** 0-based position in transactions.csv, used as a stable id. */
  index: number;
  date: string; // YYYY-MM-DD
  account: string;
  payee: string;
  group: string;
  category: string;
  memo: string;
  tag: string;
  /** inflow - outflow */
  amount: Milliunits;
  cleared: Cleared;
}

export interface BudgetRow {
  month: string; // YYYY-MM
  group: string;
  category: string;
  budgeted: Milliunits;
  activity: Milliunits;
  available: Milliunits;
}

export interface ZerozumExport {
  transactions: Tx[];
  budget: BudgetRow[];
}

export function parseMoney(s: string): Milliunits {
  const t = s.trim().replace(/,/g, "");
  if (t === "") return 0;
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`Not a number: "${s}"`);
  return Math.round(n * 1000) || 0;
}

const TX_COLUMNS = ["Date", "Account", "Payee", "Category Group", "Category", "Memo", "Tags", "Outflow", "Inflow", "Cleared"];
const BUDGET_COLUMNS = ["Month", "Category Group", "Category", "Budgeted", "Activity", "Available"];

function requireColumns(rows: Record<string, string>[], cols: string[], file: string) {
  const first = rows[0];
  if (!first) throw new Error(`${file} has no data rows`);
  const missing = cols.filter((c) => !(c in first));
  if (missing.length > 0) {
    throw new Error(`${file} is missing column(s): ${missing.join(", ")}. Is this a zerozum export?`);
  }
}

const norm = (s: string | undefined) => (s ?? "").trim();

export function parseTransactions(text: string): Tx[] {
  const rows = parseCsv(text);
  requireColumns(rows, TX_COLUMNS, "transactions.csv");
  return rows.map((r, index) => {
    const cleared = norm(r["Cleared"]).toLowerCase();
    return {
      index,
      date: norm(r["Date"]),
      account: norm(r["Account"]),
      payee: norm(r["Payee"]),
      group: norm(r["Category Group"]),
      category: norm(r["Category"]),
      memo: norm(r["Memo"]),
      tag: norm(r["Tags"]),
      amount: parseMoney(r["Inflow"] ?? "") - parseMoney(r["Outflow"] ?? "") || 0,
      cleared: cleared === "reconciled" ? "reconciled" : cleared === "cleared" ? "cleared" : "uncleared",
    };
  });
}

export function parseBudget(text: string): BudgetRow[] {
  const rows = parseCsv(text);
  requireColumns(rows, BUDGET_COLUMNS, "budget.csv");
  return rows.map((r) => ({
    month: norm(r["Month"]),
    group: norm(r["Category Group"]),
    category: norm(r["Category"]),
    budgeted: parseMoney(r["Budgeted"] ?? ""),
    activity: parseMoney(r["Activity"] ?? ""),
    available: parseMoney(r["Available"] ?? ""),
  }));
}

export function loadExport(dir: string): ZerozumExport {
  return {
    transactions: parseTransactions(readFileSync(join(dir, "transactions.csv"), "utf8")),
    budget: parseBudget(readFileSync(join(dir, "budget.csv"), "utf8")),
  };
}
