import { createInterface } from "node:readline/promises";
import {
  ACCOUNT_TYPES, guessAccountType, summarizeAccounts, type AccountType, type Config, type Gaps,
} from "./config.ts";
import type { Tx } from "./zerozum.ts";

export interface Asker {
  ask(question: string): Promise<string>;
  close(): void;
}

export function stdioAsker(): Asker {
  // Read through an async iterator so answers piped in all at once are buffered,
  // not dropped between questions.
  const rl = createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator]();
  return {
    ask: async (q) => {
      process.stdout.write(q);
      const next = await lines.next();
      return next.done ? "" : next.value;
    },
    close: () => rl.close(),
  };
}

/** Non-interactive: always take the default. Used with --yes. */
export const defaultsAsker: Asker = { ask: async () => "", close: () => {} };

function latestPastDate(txs: Tx[], today: string): string {
  return txs.reduce((m, t) => (t.date <= today && t.date > m ? t.date : m), "");
}

/**
 * Fill the config's gaps by asking. Accounts guessed "closed" are confirmed in one
 * batch; every other account is asked about individually.
 */
export async function fillGaps(
  txs: Tx[], gaps: Gaps, cfg: Config, asker: Asker, today: string, say: (s: string) => void = console.log,
): Promise<void> {
  const summaries = new Map(summarizeAccounts(txs).map((s) => [s.name, s]));
  const reference = latestPastDate(txs, today) || today;

  const guessed = gaps.accounts.map((name) => ({ name, guess: guessAccountType(summaries.get(name)!, reference) }));
  const closed = guessed.filter((g) => g.guess === "closed");
  const open = guessed.filter((g) => g.guess !== "closed");

  if (closed.length > 0) {
    say(`\n${closed.length} account(s) look closed (zero balance, nothing for a year):`);
    for (const g of closed) say(`  - ${g.name}`);
    const answer = (await asker.ask("Import all of these as closed? [Y/n] ")).trim().toLowerCase();
    if (answer === "" || answer === "y" || answer === "yes") for (const g of closed) cfg.accounts[g.name] = "closed";
    else open.push(...closed);
  }

  if (open.length > 0) {
    say("\nFor each account choose: 1 = on-budget, 2 = tracking (off-budget), 3 = closed");
    say("(tracking = a balance you watch, but whose money is not assigned to categories)");
  }
  for (const g of open) {
    const s = summaries.get(g.name)!;
    const def = ACCOUNT_TYPES.indexOf(g.guess) + 1;
    for (;;) {
      const a = (await asker.ask(`${g.name} (${s.count} rows, balance ${(s.balance / 1000).toFixed(2)}, last ${s.lastDate}) [${def}]: `)).trim();
      const n = a === "" ? def : Number(a);
      const type = ACCOUNT_TYPES[n - 1] as AccountType | undefined;
      if (type) { cfg.accounts[g.name] = type; break; }
      say("  please answer 1, 2 or 3");
    }
  }

  if (gaps.tags.length > 0) say("\nTags: type the hashtag text each tag becomes (without #), or leave empty to drop the tag.");
  for (const tag of gaps.tags) {
    const n = txs.filter((t) => t.tag === tag).length;
    const a = (await asker.ask(`Tag "${tag}" (${n} transactions) -> #`)).trim().replace(/^#/, "");
    cfg.tags[tag] = a === "" ? null : a;
  }
}
