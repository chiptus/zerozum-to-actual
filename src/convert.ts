import { FLAG_COLORS, type Config } from "./config.ts";
import type { BudgetRow, Tx } from "./zerozum.ts";

/* ---------- YNAB5 JSON (only the fields Actual's importer reads) ---------- */

export interface YnabAccount { id: string; name: string; type: "checking"; on_budget: boolean; closed: boolean; deleted: false; balance: 0; cleared_balance: 0; uncleared_balance: 0; transfer_payee_id: null }
export interface YnabPayee { id: string; name: string; transfer_account_id: null; deleted: false }
export interface YnabGroup { id: string; name: string; hidden: false; deleted: false }
export interface YnabCategory { id: string; category_group_id: string; name: string; hidden: false; deleted: false; budgeted: 0; activity: 0; balance: 0 }
export interface YnabTx {
  id: string; account_id: string; date: string; amount: number; memo: string | null;
  cleared: Tx["cleared"]; approved: true; flag_color: string | null; flag_name: string | null;
  payee_id: string | null; category_id: string | null;
  transfer_account_id: string | null; transfer_transaction_id: string | null;
  import_id: null; deleted: false;
}
export interface YnabMonth { month: string; categories: { id: string; category_group_id: string; budgeted: number }[] }
export interface YnabBudget {
  id: string; name: string; first_month: string; last_month: string;
  accounts: YnabAccount[]; payees: YnabPayee[]; payee_locations: never[];
  category_groups: YnabGroup[]; categories: YnabCategory[]; months: YnabMonth[];
  transactions: YnabTx[]; subtransactions: never[];
  scheduled_transactions: never[]; scheduled_subtransactions: never[];
}

/* ---------- audit log ---------- */

export type LogKind =
  | "account" | "tag" | "zero-amount" | "after-budget-end"
  | "unpaired-transfer" | "dropped-category-ref" | "info";
export interface LogEntry { kind: LogKind; message: string }

export interface ConvertResult {
  /** Ready to be written as the import file. */
  file: { data: { budget: YnabBudget } };
  log: LogEntry[];
  stats: { accounts: number; transactions: number; transfers: number; months: number; categories: number };
}

/* ---------- transfers ---------- */

export interface Pairing {
  /** tx index -> index of the other half */
  partner: Map<number, number>;
  /** tx index -> name of the other account, for every transfer-looking row */
  other: Map<number, string>;
  unpaired: Tx[];
}

export function pairTransfers(txs: Tx[], cfg: Config): Pairing {
  const patterns = cfg.transferPatterns.map((p) => new RegExp(p));
  const other = new Map<number, string>();
  const buckets = new Map<string, number[]>();
  const key = (acct: string, otherAcct: string, date: string, amount: number) =>
    `${acct}\u0000${otherAcct}\u0000${date}\u0000${amount === 0 ? 0 : amount}`;

  for (const t of txs) {
    for (const re of patterns) {
      const name = re.exec(t.payee)?.groups?.["account"]?.trim();
      if (name && name in cfg.accounts && name !== t.account) {
        other.set(t.index, name);
        const k = key(t.account, name, t.date, t.amount);
        const b = buckets.get(k);
        if (b) b.push(t.index);
        else buckets.set(k, [t.index]);
        break;
      }
    }
  }

  const partner = new Map<number, number>();
  const byIndex = new Map(txs.map((t) => [t.index, t]));
  const unpaired: Tx[] = [];
  for (const [index, otherAcct] of other) {
    if (partner.has(index)) continue;
    const t = byIndex.get(index)!;
    const match = buckets.get(key(otherAcct, t.account, t.date, -t.amount))?.find((j) => j !== index && !partner.has(j));
    if (match === undefined) unpaired.push(t);
    else {
      partner.set(index, match);
      partner.set(match, index);
    }
  }
  return { partner, other, unpaired };
}

/* ---------- conversion ---------- */

const accountId = (name: string) => `a:${name}`;
const groupId = (name: string) => `g:${name}`;
const categoryId = (group: string, name: string) => `c:${group}/${name}`;
const txId = (i: number) => `t:${i}`;

export function convert(txs: Tx[], budget: BudgetRow[], cfg: Config): ConvertResult {
  const log: LogEntry[] = [];
  const pairing = pairTransfers(txs, cfg);

  // accounts
  const accountNames = Object.keys(cfg.accounts);
  const accounts: YnabAccount[] = accountNames.map((name) => {
    const type = cfg.accounts[name]!;
    log.push({ kind: "account", message: `${name} -> ${type}` });
    return {
      id: accountId(name), name, type: "checking", on_budget: type !== "tracking",
      closed: type === "closed", deleted: false, balance: 0, cleared_balance: 0,
      uncleared_balance: 0, transfer_payee_id: null,
    };
  });

  // categories: union of the budget file and the transactions
  const groups = new Map<string, YnabGroup>();
  const categories = new Map<string, YnabCategory>();
  const addCategory = (group: string, category: string) => {
    if (!group || !category) return;
    if (!groups.has(group)) groups.set(group, { id: groupId(group), name: group, hidden: false, deleted: false });
    const id = categoryId(group, category);
    if (!categories.has(id)) {
      categories.set(id, { id, category_group_id: groupId(group), name: category, hidden: false, deleted: false, budgeted: 0, activity: 0, balance: 0 });
    }
  };
  for (const r of budget) addCategory(r.group, r.category);
  for (const t of txs) addCategory(t.group, t.category);

  // payees: every non-transfer payee name
  const payees = new Map<string, YnabPayee>();
  const payeeFor = (name: string): string | null => {
    if (!name) return null;
    if (!payees.has(name)) payees.set(name, { id: `p:${name}`, name, transfer_account_id: null, deleted: false });
    return `p:${name}`;
  };

  // tags -> flags. Several tags mapped to the same hashtag share the colour of
  // the first one in the config, so Actual's importer does not append "-colour"
  // to the hashtag.
  const colorForHashtag = new Map<string, string>();
  for (const [tag, hashtag] of Object.entries(cfg.tags)) {
    if (hashtag === null) {
      log.push({ kind: "tag", message: `${tag} -> (dropped)` });
      continue;
    }
    const color = (FLAG_COLORS as readonly string[]).includes(tag.toLowerCase()) ? tag.toLowerCase() : "blue";
    if (!colorForHashtag.has(hashtag)) colorForHashtag.set(hashtag, color);
    log.push({ kind: "tag", message: `${tag} -> #${hashtag}` });
  }

  const groupless = new Map<string, number>();
  const lastBudgetMonth = budget.reduce((m, r) => (r.month > m ? r.month : m), "");
  const ynabTxs: YnabTx[] = txs.map((t) => {
    const partner = pairing.partner.get(t.index);
    const otherName = pairing.other.get(t.index);
    const hashtag = t.tag ? cfg.tags[t.tag] ?? null : null;

    if (t.amount === 0) {
      log.push({ kind: "zero-amount", message: `${t.date} ${t.account} "${t.payee}" (row ${t.index + 2}) has no amount; kept` });
    }
    if (lastBudgetMonth && t.date.slice(0, 7) > lastBudgetMonth) {
      log.push({ kind: "after-budget-end", message: `${t.date} ${t.account} "${t.payee}" (row ${t.index + 2}) is dated after the last budget month ${lastBudgetMonth}; kept` });
    }
    if (t.category && !t.group) {
      groupless.set(t.category, (groupless.get(t.category) ?? 0) + 1);
    }

    return {
      id: txId(t.index),
      account_id: accountId(t.account),
      date: t.date,
      amount: t.amount,
      memo: t.memo || null,
      cleared: t.cleared,
      approved: true,
      flag_color: hashtag ? colorForHashtag.get(hashtag) ?? null : null,
      flag_name: hashtag,
      payee_id: partner !== undefined ? null : payeeFor(t.payee),
      category_id: t.group && t.category ? categoryId(t.group, t.category) : null,
      transfer_account_id: partner !== undefined && otherName ? accountId(otherName) : null,
      transfer_transaction_id: partner !== undefined ? txId(partner) : null,
      import_id: null,
      deleted: false,
    };
  });

  for (const [name, n] of groupless) {
    log.push({ kind: "dropped-category-ref", message: `${n} row(s) use category "${name}" which has no category group (zerozum's placeholder for uncategorised transfers); left uncategorised` });
  }

  for (const t of pairing.unpaired) {
    log.push({ kind: "unpaired-transfer", message: `${t.date} ${t.account} "${t.payee}" ${(t.amount / 1000).toFixed(2)} (row ${t.index + 2}) has no matching row in "${pairing.other.get(t.index)}"; imported as a normal transaction` });
  }

  // months: every category that has a budget row, except income (Actual handles it itself)
  const byMonth = new Map<string, YnabMonth>();
  for (const r of budget) {
    if (!r.group || !r.category || r.group === "Income") continue;
    const month = byMonth.get(r.month) ?? { month: `${r.month}-01`, categories: [] };
    month.categories.push({ id: categoryId(r.group, r.category), category_group_id: groupId(r.group), budgeted: r.budgeted });
    byMonth.set(r.month, month);
  }
  const months = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));

  const transfers = pairing.partner.size / 2;
  const first = months[0]?.month ?? "";
  const last = months[months.length - 1]?.month ?? "";
  return {
    file: {
      data: {
        budget: {
          id: "zerozum", name: cfg.budgetName, first_month: first, last_month: last,
          accounts, payees: [...payees.values()], payee_locations: [],
          category_groups: [...groups.values()], categories: [...categories.values()],
          months, transactions: ynabTxs, subtransactions: [],
          scheduled_transactions: [], scheduled_subtransactions: [],
        },
      },
    },
    log,
    stats: { accounts: accounts.length, transactions: ynabTxs.length, transfers, months: months.length, categories: categories.size },
  };
}

export function renderLog(result: ConvertResult): string {
  const out: string[] = ["# Conversion log", ""];
  const s = result.stats;
  out.push(`- ${s.accounts} accounts, ${s.transactions} transactions (${s.transfers} linked transfers), ${s.categories} categories, ${s.months} months of budget`, "");
  const titles: Record<LogKind, string> = {
    account: "Account types", tag: "Tag mapping", "zero-amount": "Zero-amount rows (kept)",
    "after-budget-end": "Rows dated after the last budget month (kept)",
    "unpaired-transfer": "Transfers with no matching other half", "dropped-category-ref": "Category problems", info: "Notes",
  };
  for (const kind of Object.keys(titles) as LogKind[]) {
    const entries = result.log.filter((e) => e.kind === kind);
    if (entries.length === 0) continue;
    out.push(`## ${titles[kind]} (${entries.length})`, "", ...entries.map((e) => `- ${e.message}`), "");
  }
  return out.join("\n");
}
