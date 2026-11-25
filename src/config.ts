import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Tx } from "./zerozum.ts";

export type AccountType = "on-budget" | "tracking" | "closed";

export interface Config {
  /** Every account in the export must have a type. */
  accounts: Record<string, AccountType>;
  /** Tag name -> hashtag text (without #), or null to drop the tag. */
  tags: Record<string, string | null>;
  /**
   * Regexes that recognise a transfer payee. Each needs a named group `account`
   * holding the name of the other account. English zerozum defaults.
   */
  transferPatterns: string[];
  /** Name given to the imported budget. */
  budgetName: string;
}

export const DEFAULT_TRANSFER_PATTERNS = [
  "^Transfer (?:to|from) (?<account>.+)$",
  "^Payment (?:to|from) (?<account>.+)$",
];

export const ACCOUNT_TYPES: AccountType[] = ["on-budget", "tracking", "closed"];

export function emptyConfig(): Config {
  return { accounts: {}, tags: {}, transferPatterns: [...DEFAULT_TRANSFER_PATTERNS], budgetName: "zerozum" };
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) return emptyConfig();
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Config>;
  const cfg = { ...emptyConfig(), ...raw };
  for (const [name, type] of Object.entries(cfg.accounts)) {
    if (!ACCOUNT_TYPES.includes(type)) {
      throw new Error(`Config: account "${name}" has invalid type "${type}" (use ${ACCOUNT_TYPES.join(", ")})`);
    }
  }
  for (const p of cfg.transferPatterns) new RegExp(p); // fail early on a bad regex
  return cfg;
}

export function saveConfig(path: string, cfg: Config): void {
  writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n");
}

export interface Gaps {
  accounts: string[];
  tags: string[];
}

/** Accounts and tags that appear in the export but have no answer in the config. */
export function findGaps(txs: Tx[], cfg: Config): Gaps {
  const accounts = [...new Set(txs.map((t) => t.account))].filter((a) => a !== "" && !(a in cfg.accounts));
  const tags = [...new Set(txs.map((t) => t.tag))].filter((t) => t !== "" && !(t in cfg.tags));
  return { accounts, tags };
}

export interface AccountSummary {
  name: string;
  count: number;
  lastDate: string;
  balance: number;
}

export function summarizeAccounts(txs: Tx[]): AccountSummary[] {
  const map = new Map<string, AccountSummary>();
  for (const t of txs) {
    const s = map.get(t.account) ?? { name: t.account, count: 0, lastDate: "", balance: 0 };
    s.count++;
    if (t.date > s.lastDate) s.lastDate = t.date;
    s.balance += t.amount;
    map.set(t.account, s);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

/**
 * Best guess for an account's type. Only "on-budget" and "closed" are ever guessed:
 * telling a tracking account apart needs the user.
 * Closed = zero balance and nothing for a year before `today`.
 */
export function guessAccountType(s: AccountSummary, today: string): AccountType {
  const cutoff = new Date(today);
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  const stale = s.lastDate < cutoff.toISOString().slice(0, 10);
  return s.balance === 0 && stale ? "closed" : "on-budget";
}

export const FLAG_COLORS = ["red", "orange", "yellow", "green", "blue", "purple"] as const;
