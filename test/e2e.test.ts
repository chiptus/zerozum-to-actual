import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import type { YnabBudget } from "../src/convert.ts";
import { fakeActualExport } from "./helpers.ts";

// ZZ_CLI lets the same tests run against the built package (npm run test:dist).
const CLI = join(import.meta.dirname, "..", process.env["ZZ_CLI"] ?? "src/cli.ts");
const FIXTURE = join(import.meta.dirname, "fixtures", "sample-export");
let dir: string;

const run = (args: string[], input = "") =>
  spawnSync(process.execPath, [CLI, ...args], { input, encoding: "utf8" });

before(() => {
  dir = mkdtempSync(join(tmpdir(), "zz-e2e-"));
  cpSync(FIXTURE, dir, { recursive: true });
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("init asks about accounts and tags and saves the answers", () => {
  // Old Envelope looks closed (batch yes); then Checking, חיסכון, Savings; then tags Blue, Orange, Red, Green
  const answers = ["y", "1", "2", "2", "", "savings", "bills", "#savings"].join("\n") + "\n";
  const r = run(["init", dir], answers);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Old Envelope/);

  const cfg = loadConfig(join(dir, "zerozum-to-actual.config.json"));
  assert.deepEqual(cfg.accounts, { "Old Envelope": "closed", Checking: "on-budget", חיסכון: "tracking", Savings: "tracking" });
  assert.deepEqual(cfg.tags, { Blue: null, Orange: "savings", Red: "bills", Green: "savings" });
});

test("a second run does not ask again", () => {
  const r = run(["init", dir], "");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Import all of these as closed/);
});

test("convert writes the import file and an audit log", () => {
  const r = run(["convert", dir]);
  assert.equal(r.status, 0, r.stderr);
  const budget = (JSON.parse(readFileSync(join(dir, "out", "ynab5.json"), "utf8")) as { data: { budget: YnabBudget } }).data.budget;
  assert.equal(budget.transactions.length, 13);
  assert.equal(budget.transactions.filter((t) => t.transfer_transaction_id).length, 6);
  assert.match(readFileSync(join(dir, "out", "conversion-log.md"), "utf8"), /Transfers with no matching other half \(1\)/);
  assert.match(r.stdout, /1 transfer row/);
});

test("verify passes on a faithful import and defaults to the export date", () => {
  const budget = (JSON.parse(readFileSync(join(dir, "out", "ynab5.json"), "utf8")) as { data: { budget: YnabBudget } }).data.budget;
  writeFileSync(join(dir, "actual-export.zip"), fakeActualExport(budget));
  const exportDay = new Date(2024, 1, 1, 12);
  utimesSync(join(dir, "budget.csv"), exportDay, exportDay);

  const r = run(["verify", dir, join(dir, "actual-export.zip")]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Comparing as of 2024-02-01/);
  assert.match(r.stdout, /import verified/);
  assert.doesNotMatch(r.stdout, /FAIL/);
});

test("verify exits 2 when Actual's data is wrong", () => {
  const budget = (JSON.parse(readFileSync(join(dir, "out", "ynab5.json"), "utf8")) as { data: { budget: YnabBudget } }).data.budget;
  writeFileSync(join(dir, "broken.zip"), fakeActualExport(budget, (db) => db.exec("UPDATE transactions SET amount = amount + 100 WHERE id = 't:3'")));
  const r = run(["verify", dir, join(dir, "broken.zip"), "--as-of", "2024-02-01"]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /FAIL {2}Account balances/);
});

test("a bad export folder gives a clear error", () => {
  const empty = mkdtempSync(join(tmpdir(), "zz-empty-"));
  const r = run(["convert", empty]);
  rmSync(empty, { recursive: true, force: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Error: ENOENT|Error:/);
  assert.equal(existsSync(join(empty, "out")), false);
});
