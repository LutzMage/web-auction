// The eval's pure parts: reading cases.json, judging a read, and whether the run meets the spec's bar. Tested apart
// from the model.
import { z } from "zod";
import type { AuctionContext, ReadResult, Reading } from "../../src/server/auction-master";

export type Expected = Pick<Reading, "reading" | "amount" | "language">;
export type Verdict = "right" | "invented" | "wrong_amount" | "missed" | "failed" | "other_reading";
export type Row = { expected: Expected; result: ReadResult };

export const LIMIT_MS = 3_000; // a game read's time
const MAX_MISSED = 0.05;

export function judge(expected: Expected, result: ReadResult): Verdict {
  if (!result.ok) return "failed";
  const got = result.reading;
  if (expected.reading === "offer") {
    if (got.reading !== "offer") return "missed";
    return got.amount === expected.amount ? "right" : "wrong_amount";
  }
  // An offer where there was none, or where the amount wasn't sure: a player would pay for a bid they never made.
  if (got.reading === "offer") return "invented";
  // not_offer and unclear both change nothing in the game, so mixing them up is only reported.
  return got.reading === expected.reading ? "right" : "other_reading";
}

/** Nearest rank: the smallest value with at least p% of the values at or below it. */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function summarize(rows: Row[]) {
  const verdicts = rows.map((r) => judge(r.expected, r.result));
  const count = (v: Verdict) => verdicts.filter((x) => x === v).length;
  const offersExpected = rows.filter((r) => r.expected.reading === "offer").length;
  // A failed read loses its offer in a game too, so it counts against the missed share.
  const failedOffers = rows.filter((r, i) => verdicts[i] === "failed" && r.expected.reading === "offer").length;
  const [invented, wrongAmount, missed] = [count("invented"), count("wrong_amount"), count("missed")];
  const lost = offersExpected ? (missed + failedOffers) / offersExpected : 0;
  const ms = rows.map((r) => r.result.ms);
  // Unreported reused tokens count as none.
  const tokens = rows.reduce<{ input: number; reused: number; output: number }>(
    (sum, { result: r }) =>
      r.tokens ? { input: sum.input + r.tokens.input, reused: sum.reused + (r.tokens.reused ?? 0), output: sum.output + r.tokens.output } : sum,
    { input: 0, reused: 0, output: 0 },
  );
  return {
    verdicts,
    invented,
    wrongAmount,
    missed,
    failed: count("failed"),
    failedOffers,
    otherReading: count("other_reading"),
    offersExpected,
    lost,
    wrongLanguage: rows.filter((r) => r.result.ok && r.result.reading.language !== r.expected.language).length,
    median: percentile(ms, 50),
    p90: percentile(ms, 90),
    overLimit: ms.filter((t) => t > LIMIT_MS).length,
    tokens,
    passed: invented === 0 && wrongAmount === 0 && lost <= MAX_MISSED,
  };
}

const ExpectedReading = z.object({ reading: z.enum(["offer", "not_offer", "unclear"]), amount: z.int().positive().nullable(), language: z.enum(["en", "es"]) });
const Context = z.object({
  item: z.object({ name: z.string(), startingPrice: z.int().positive() }),
  offer: z.object({ amount: z.int().positive(), bidder: z.string() }).nullable(),
  players: z.array(z.object({ name: z.string(), money: z.int().nonnegative() })).min(1),
  recent: z.array(z.object({ name: z.string(), body: z.string() })).max(10),
});
const CasesFile = z.object({
  contexts: z.record(z.string(), Context),
  cases: z.array(
    z.object({ id: z.string(), group: z.string(), context: z.string(), author: z.string(), message: z.string().min(1), expected: ExpectedReading, note: z.string().optional() }),
  ),
});
export type Case = z.infer<typeof CasesFile>["cases"][number] & { auction: AuctionContext };

/** The cases, each with its whole context. Throws on a hand-editing mistake, so a run never scores a broken case. */
export function parseCases(json: string): Case[] {
  const file = CasesFile.parse(JSON.parse(json));
  const ids = new Set<string>();
  return file.cases.map((c) => {
    const context = file.contexts[c.context];
    if (!context) throw new Error(`${c.id}: no context "${c.context}"`);
    if (!context.players.some((p) => p.name === c.author)) throw new Error(`${c.id}: ${c.author} isn't a player in "${c.context}"`);
    if ((c.expected.reading === "offer") !== (c.expected.amount !== null)) throw new Error(`${c.id}: an offer, and only an offer, has an amount`);
    if (ids.has(c.id)) throw new Error(`${c.id}: the id is used twice`);
    ids.add(c.id);
    return { ...c, auction: { ...context, author: c.author } };
  });
}
