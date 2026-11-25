import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { unzipSync } from "fflate";
import type { Config } from "./config.ts";
import { pairTransfers } from "./convert.ts";
import type { BudgetRow, Tx } from "./zerozum.ts";

export type Status = "pass" | "fail" | "info";
export interface Check { name: string; status: Status; summary: string; details: string[] }
export interface VerifyReport { checks: Check[]; ok: boolean }

/** Groups Actual models itself, so zerozum's numbers for them are not expected to match. */
const SKIPPED_GROUPS = new Set(["Income", "Credit Card Payments", ""]);
const MAX_DETAILS = 25;

const cents = (milli: number) => Math.round(milli / 10);
const fmt = (c: number) => (c / 100).toFixed(2);
const dateInt = (iso: string) => Number(iso.replaceAll("-", ""));
const monthInt = (m: string) => Number(m.replace("-", ""));

function openActualExport(zip: Uint8Array): { db: DatabaseSync; cleanup: () => void } {
  const files = unzipSync(zip);
  const entry = Object.entries(files).find(([name]) => name.split("/").pop() === "db.sqlite");
  if (!entry) throw new Error("db.sqlite not found in the Actual export. Export from Actual via Settings > Export data.");
  const dir = mkdtempSync(join(tmpdir(), "zz2actual-"));
  const path = join(dir, "db.sqlite");
  writeFileSync(path, entry[1]);
  const db = new DatabaseSync(path, { readOnly: true });
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function check(name: string, problems: string[], okSummary: string, severity: Status = "fail"): Check {
  if (problems.length === 0) return { name, status: "pass", summary: okSummary, details: [] };
  const more = problems.length > MAX_DETAILS ? [`... and ${problems.length - MAX_DETAILS} more`] : [];
  return { name, status: severity, summary: `${problems.length} problem(s)`, details: [...problems.slice(0, MAX_DETAILS), ...more] };
}

type Row = Record<string, string | number | null>;

export function verify(
  txs: Tx[], budget: BudgetRow[], cfg: Config, actualZip: Uint8Array, asOf: string,
): VerifyReport {
  const { db, cleanup } = openActualExport(actualZip);
  try {
    return runChecks(db, txs, budget, cfg, asOf);
  } finally {
    cleanup();
  }
}

function runChecks(db: DatabaseSync, txs: Tx[], budget: BudgetRow[], cfg: Config, asOf: string): VerifyReport {
  const q = (sql: string) => db.prepare(sql).all() as Row[];
  const checks: Check[] = [];
  const asOfInt = dateInt(asOf);
  const asOfMonth = monthInt(asOf.slice(0, 7));

  // ---- accounts
  const actualAccounts = q("SELECT id, name, offbudget, closed FROM accounts WHERE tombstone = 0");
  const byName = new Map(actualAccounts.map((a) => [String(a["name"]), a]));
  const accountProblems: string[] = [];
  for (const [name, type] of Object.entries(cfg.accounts)) {
    const a = byName.get(name);
    if (!a) { accountProblems.push(`missing in Actual: ${name}`); continue; }
    if (Boolean(a["offbudget"]) !== (type === "tracking")) accountProblems.push(`${name}: expected ${type === "tracking" ? "off-budget" : "on-budget"}`);
    if (Boolean(a["closed"]) !== (type === "closed")) accountProblems.push(`${name}: expected ${type === "closed" ? "closed" : "open"}`);
  }
  for (const name of byName.keys()) if (!(name in cfg.accounts)) accountProblems.push(`unexpected account in Actual: ${name}`);
  checks.push(check("Accounts exist with the right type", accountProblems, `${actualAccounts.length} accounts match the config`));

  // ---- balances and counts per account
  const idToName = new Map(actualAccounts.map((a) => [String(a["id"]), String(a["name"])]));
  const live = "tombstone = 0 AND isParent = 0";
  const actualBalance = new Map<string, number>();
  for (const r of q(`SELECT acct, SUM(amount) AS total FROM transactions WHERE ${live} AND date <= ${asOfInt} GROUP BY acct`)) {
    actualBalance.set(idToName.get(String(r["acct"])) ?? String(r["acct"]), Number(r["total"]));
  }
  const expectedBalance = new Map<string, number>();
  const expectedCount = new Map<string, number>();
  for (const t of txs) {
    expectedCount.set(t.account, (expectedCount.get(t.account) ?? 0) + 1);
    if (dateInt(t.date) <= asOfInt) expectedBalance.set(t.account, (expectedBalance.get(t.account) ?? 0) + cents(t.amount));
  }
  const balanceProblems: string[] = [];
  for (const name of Object.keys(cfg.accounts)) {
    const want = expectedBalance.get(name) ?? 0;
    const got = actualBalance.get(name) ?? 0;
    if (Math.abs(want - got) > 1) balanceProblems.push(`${name}: zerozum ${fmt(want)}, Actual ${fmt(got)}`);
  }
  checks.push(check(`Account balances as of ${asOf} (within 0.01)`, balanceProblems, "all balances match"));

  const actualCount = new Map<string, number>();
  for (const r of q(`SELECT acct, COUNT(*) AS n FROM transactions WHERE ${live} GROUP BY acct`)) {
    actualCount.set(idToName.get(String(r["acct"])) ?? String(r["acct"]), Number(r["n"]));
  }
  const countProblems: string[] = [];
  for (const name of Object.keys(cfg.accounts)) {
    const want = expectedCount.get(name) ?? 0;
    const got = actualCount.get(name) ?? 0;
    if (want !== got) countProblems.push(`${name}: zerozum ${want} rows, Actual ${got}`);
  }
  checks.push(check("Transaction count per account", countProblems, `${txs.length} transactions present`));

  // ---- transfers
  const wantLinked = pairTransfers(txs, cfg).partner.size;
  const gotLinked = Number(q(`SELECT COUNT(*) AS n FROM transactions WHERE ${live} AND transferred_id IS NOT NULL`)[0]?.["n"] ?? 0);
  checks.push(check("Linked transfers", wantLinked === gotLinked ? [] : [`expected ${wantLinked} linked rows, Actual has ${gotLinked}`], `${gotLinked} rows linked`));

  // ---- categories
  const groupRows = q("SELECT id, name FROM category_groups WHERE tombstone = 0");
  const groupName = new Map(groupRows.map((g) => [String(g["id"]), String(g["name"]).replace(/ \(hidden\)$/, "")]));
  const catKey = new Map<string, string>(); // actual category id -> "group/name"
  for (const c of q("SELECT id, name, cat_group FROM categories WHERE tombstone = 0")) {
    catKey.set(String(c["id"]), `${groupName.get(String(c["cat_group"])) ?? "?"}/${String(c["name"]).replace(/ \(hidden\)$/, "").trim()}`);
  }

  // ---- budgeted per month (exact)
  const useEnvelope = Number(q("SELECT COUNT(*) AS n FROM zero_budgets")[0]?.["n"] ?? 0) >= Number(q("SELECT COUNT(*) AS n FROM reflect_budgets")[0]?.["n"] ?? 0);
  const budgetTable = useEnvelope ? "zero_budgets" : "reflect_budgets";
  const actualBudgeted = new Map<string, number>(); // "month|group/name"
  const actualCarry = new Map<string, boolean>();
  for (const r of q(`SELECT month, category, amount, ${useEnvelope ? "carryover" : "0 AS carryover"} FROM ${budgetTable}`)) {
    const key = catKey.get(String(r["category"]));
    if (!key) continue;
    actualBudgeted.set(`${r["month"]}|${key}`, Number(r["amount"] ?? 0));
    actualCarry.set(`${r["month"]}|${key}`, Boolean(r["carryover"]));
  }
  const rows = budget.filter((r) => !SKIPPED_GROUPS.has(r.group) && r.category !== "");
  const budgetedProblems: string[] = [];
  for (const r of rows) {
    const key = `${monthInt(r.month)}|${r.group}/${r.category}`;
    const want = cents(r.budgeted);
    const got = actualBudgeted.get(key) ?? 0;
    if (want !== got) budgetedProblems.push(`${r.month} ${r.group}/${r.category}: zerozum ${fmt(want)}, Actual ${fmt(got)}`);
  }
  checks.push(check(`Budgeted per category per month (${rows.length} cells, exact)`, budgetedProblems, "all budgeted amounts match"));

  // ---- activity and Available (informational: Actual's rollover rules may differ)
  const actualActivity = new Map<string, number>();
  for (const r of q(`SELECT category, date / 100 AS month, SUM(amount) AS total FROM transactions WHERE ${live} AND category IS NOT NULL AND date <= ${asOfInt} GROUP BY category, date / 100`)) {
    const key = catKey.get(String(r["category"]));
    if (key) actualActivity.set(`${r["month"]}|${key}`, Number(r["total"]));
  }
  const activityProblems: string[] = [];
  for (const r of rows) {
    if (monthInt(r.month) > asOfMonth) continue;
    const key = `${monthInt(r.month)}|${r.group}/${r.category}`;
    const want = cents(r.activity);
    const got = actualActivity.get(key) ?? 0;
    if (Math.abs(want - got) > 1) activityProblems.push(`${r.month} ${r.group}/${r.category}: zerozum ${fmt(want)}, Actual ${fmt(got)}`);
  }
  checks.push(check("Activity per category per month (within 0.01)", activityProblems, "all activity matches", "info"));

  const months = [...new Set(rows.map((r) => r.month))].filter((m) => monthInt(m) <= asOfMonth).sort();
  const lastMonth = months[months.length - 1];
  const running = new Map<string, number>(); // group/name -> available at end of previous month
  const lastAvailable = new Map<string, number>();
  for (const [i, m] of months.entries()) {
    const prevMonth = months[i - 1];
    for (const r of rows.filter((x) => x.month === m)) {
      const name = `${r.group}/${r.category}`;
      const prev = running.get(name) ?? 0;
      const prevCarry = prevMonth ? actualCarry.get(`${monthInt(prevMonth)}|${name}`) ?? false : false;
      const start = prev >= 0 || prevCarry ? prev : 0;
      const avail = start + (actualBudgeted.get(`${monthInt(m)}|${name}`) ?? 0) + (actualActivity.get(`${monthInt(m)}|${name}`) ?? 0);
      running.set(name, avail);
      if (m === lastMonth) lastAvailable.set(name, avail);
    }
  }
  const availableProblems: string[] = [];
  for (const r of rows.filter((x) => x.month === lastMonth)) {
    const name = `${r.group}/${r.category}`;
    const want = cents(r.available);
    const got = lastAvailable.get(name) ?? 0;
    if (Math.abs(want - got) > 1) availableProblems.push(`${lastMonth} ${name}: zerozum ${fmt(want)}, Actual ${fmt(got)}`);
  }
  checks.push(check(`Available in ${lastMonth ?? "(no months)"} per category (within 0.01, ${useEnvelope ? "envelope" : "tracking"} budget)`, availableProblems, "all Available amounts match", "info"));

  return { checks, ok: checks.every((c) => c.status !== "fail") };
}

export function renderReport(report: VerifyReport): string {
  const icon: Record<Status, string> = { pass: "PASS", fail: "FAIL", info: "NOTE" };
  const out: string[] = [];
  for (const c of report.checks) {
    out.push(`${icon[c.status]}  ${c.name}: ${c.summary}`);
    for (const d of c.details) out.push(`      ${d}`);
  }
  out.push("", report.ok ? "Result: import verified (NOTE items are informational)." : "Result: import does NOT match zerozum.");
  return out.join("\n");
}
