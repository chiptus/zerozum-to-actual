#!/usr/bin/env node
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findGaps, loadConfig, saveConfig, type Config } from "./config.ts";
import { convert, renderLog } from "./convert.ts";
import { defaultsAsker, fillGaps, stdioAsker } from "./prompts.ts";
import { renderReport, verify } from "./verify.ts";
import { loadExport } from "./zerozum.ts";

const USAGE = `zerozum-to-actual

  init     <export-dir>                       ask about accounts and tags, save the answers
  convert  <export-dir>                       write ynab5.json + conversion-log.md
  verify   <export-dir> <actual-export.zip>   compare an Actual export with the zerozum export

Options
  --config <file>   answers file (default: <export-dir>/zerozum-to-actual.config.json)
  --out <dir>       convert: output folder (default: <export-dir>/out)
  --as-of <date>    verify: compare as of this date, YYYY-MM-DD
                    (default: the day budget.csv was last modified, i.e. the export day)
  --yes             init/convert: accept the default answer for every question
`;

const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => isoDate(new Date());

/**
 * zerozum's numbers are a snapshot of the day it was exported, so verify compares
 * as of that day. The file's modification time is the closest record of it.
 */
function exportDate(exportDir: string): string {
  return isoDate(statSync(join(exportDir, "budget.csv")).mtime);
}

async function ensureConfig(exportDir: string, configPath: string, yes: boolean): Promise<{ cfg: Config; txs: ReturnType<typeof loadExport>["transactions"]; budget: ReturnType<typeof loadExport>["budget"] }> {
  const { transactions, budget } = loadExport(exportDir);
  const cfg = loadConfig(configPath);
  const gaps = findGaps(transactions, cfg);
  if (gaps.accounts.length > 0 || gaps.tags.length > 0) {
    const asker = yes ? defaultsAsker : stdioAsker();
    try {
      await fillGaps(transactions, gaps, cfg, asker, today());
    } finally {
      asker.close();
    }
    saveConfig(configPath, cfg);
    console.log(`\nSaved answers to ${configPath}`);
  }
  return { cfg, txs: transactions, budget };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string" }, out: { type: "string" }, "as-of": { type: "string" },
      yes: { type: "boolean", default: false }, help: { type: "boolean", default: false },
    },
  });
  const [command, exportArg, extra] = positionals;
  if (values.help || !command || !exportArg) {
    console.log(USAGE);
    process.exit(command ? 1 : 0);
  }
  const exportDir = resolve(exportArg);
  const configPath = resolve(values.config ?? join(exportDir, "zerozum-to-actual.config.json"));

  if (command === "init") {
    await ensureConfig(exportDir, configPath, values.yes);
    console.log("Config is complete.");
  } else if (command === "convert") {
    const { cfg, txs, budget } = await ensureConfig(exportDir, configPath, values.yes);
    const result = convert(txs, budget, cfg);
    const out = resolve(values.out ?? join(exportDir, "out"));
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "ynab5.json"), JSON.stringify(result.file));
    writeFileSync(join(out, "conversion-log.md"), renderLog(result));
    const s = result.stats;
    console.log(`Wrote ${join(out, "ynab5.json")}`);
    console.log(`  ${s.accounts} accounts, ${s.transactions} transactions (${s.transfers} transfers linked), ${s.categories} categories, ${s.months} months`);
    console.log(`  audit log: ${join(out, "conversion-log.md")}`);
    const unpaired = result.log.filter((e) => e.kind === "unpaired-transfer").length;
    if (unpaired > 0) console.log(`  ${unpaired} transfer row(s) had no matching other half (see log)`);
  } else if (command === "verify") {
    if (!extra) { console.log(USAGE); process.exit(1); }
    const { cfg, txs, budget } = await ensureConfig(exportDir, configPath, true);
    const asOf = values["as-of"] ?? exportDate(exportDir);
    if (!values["as-of"]) console.log(`Comparing as of ${asOf} (the day budget.csv was exported; override with --as-of)\n`);
    const report = verify(txs, budget, cfg, readFileSync(resolve(extra)), asOf);
    console.log(renderReport(report));
    process.exit(report.ok ? 0 : 2);
  } else {
    console.log(USAGE);
    process.exit(1);
  }
}

main().catch((e: unknown) => {
  console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
