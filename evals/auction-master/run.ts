// npm run eval: reads every case with the game's reader, one at a time, and checks the spec's bar. Needs Strata
// running and AUCTION_MASTER_URL and AUCTION_MASTER_KEY in .env. Prints neither.
import { readFileSync } from "node:fs";
import { readMessage, warmUp, type ReadResult } from "../../src/server/auction-master";
import { LIMIT_MS, parseCases, summarize, type Expected } from "./score";

// Generous, so a slow read shows its real time; reads over LIMIT_MS are counted apart.
const READ_LIMIT_MS = 30_000;

const shown = (r: Expected) => (r.reading === "offer" ? `offer $${r.amount}` : r.reading) + ` (${r.language})`;
const got = (r: ReadResult) => (r.ok ? shown(r.reading) : `failed: ${r.reason}${r.status ? ` ${r.status}` : ""}`);

async function main(): Promise<number> {
  const { AUCTION_MASTER_URL: url, AUCTION_MASTER_KEY: key } = process.env;
  if (!url || !key) {
    console.error("Set AUCTION_MASTER_URL and AUCTION_MASTER_KEY in .env (Strata's address and key) first.");
    return 2;
  }
  const config = { url, key };
  // npm runs scripts from the project's root.
  const cases = parseCases(readFileSync("evals/auction-master/cases.json", "utf8"));

  // Builds Strata's kept prefix, as the game does at a game's start. Not counted.
  const warm = await warmUp(config, AbortSignal.timeout(READ_LIMIT_MS));
  console.log(`Warm-up: ${warm.ms} ms, ${warm.ok ? `${warm.tokens.reused ?? "?"} of ${warm.tokens.input} prompt tokens reused` : got(warm)} (not counted)\n`);

  const rows = [];
  for (const [i, c] of cases.entries()) {
    const result = await readMessage(config, c.message, c.auction, AbortSignal.timeout(READ_LIMIT_MS));
    rows.push({ expected: c.expected, result });
    console.log(`${String(i + 1).padStart(3)}/${cases.length} ${c.id.padEnd(14)} ${String(result.ms).padStart(6)} ms  ${got(result)}`);
  }

  const s = summarize(rows);
  const pct = (n: number, of: number) => `${n} of ${of} (${of ? ((100 * n) / of).toFixed(1) : "0.0"}%)`;
  const per = (n: number) => Math.round(n / rows.length);
  console.log(`
Cases: ${rows.length}, ${s.offersExpected} of them offers
Invented offers: ${s.invented}
Wrong amounts: ${s.wrongAmount}
Missed offers: ${pct(s.missed, s.offersExpected)}
Failed reads: ${s.failed} (${s.failedOffers} of them offers, which count as missed for the bar)
Lost offers (missed + failed): ${pct(s.missed + s.failedOffers, s.offersExpected)}
Not an offer read as unclear, or the other way (no effect in a game): ${s.otherReading}
Wrong language: ${s.wrongLanguage}
Time per read: median ${s.median} ms, 90th percentile ${s.p90} ms, over ${LIMIT_MS / 1000} s: ${pct(s.overLimit, rows.length)}
Tokens: ${s.tokens.input} in (${s.tokens.reused} reused), ${s.tokens.output} out; per read ${per(s.tokens.input)} in, ${per(s.tokens.reused)} reused, ${per(s.tokens.output)} out`);

  const wrong = rows.flatMap((r, i) => {
    const c = cases[i];
    const languageOff = r.result.ok && r.result.reading.language !== c.expected.language;
    if (s.verdicts[i] === "right" && !languageOff) return [];
    const verdict = s.verdicts[i] === "right" ? "language" : s.verdicts[i];
    return [`  ${verdict.padEnd(13)} ${c.id.padEnd(14)} ${JSON.stringify(c.message)}: expected ${shown(c.expected)}, got ${got(r.result)}`];
  });
  if (wrong.length) console.log(`\nWrong cases:\n${wrong.join("\n")}`);
  if (s.overLimit > rows.length / 10) console.log(`\nMore than 1 read in 10 took over ${LIMIT_MS / 1000} s: the user decides before switching it on.`);

  console.log(`\nThe bar (no invented offers, no wrong amounts, at most 5% of offers lost): ${s.passed ? "met" : "NOT met"}`);
  return s.passed ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(2);
  },
);
