import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { SYSTEM_PROMPT, type ReadResult } from "../../src/server/auction-master";
import { judge, parseCases, percentile, summarize, type Expected } from "./score";

const tokens = { input: 2600, reused: 2390, output: 26 };
const read = (reading: "offer" | "not_offer" | "unclear", amount: number | null, language: "en" | "es" = "en", ms = 1000): ReadResult => ({
  ok: true,
  reading: { reading, amount, language },
  tokens,
  ms,
});
const failed: ReadResult = { ok: false, reason: "timeout", ms: 30_000 };
const offer = (amount: number): Expected => ({ reading: "offer", amount, language: "en" });
const notOffer: Expected = { reading: "not_offer", amount: null, language: "en" };
const unclear: Expected = { reading: "unclear", amount: null, language: "en" };

test("judges each read against its expected reading", () => {
  expect(judge(offer(350), read("offer", 350))).toBe("right");
  expect(judge(offer(350), read("offer", 340))).toBe("wrong_amount");
  expect(judge(offer(350), read("unclear", null))).toBe("missed");
  expect(judge(offer(350), read("not_offer", null))).toBe("missed");
  expect(judge(notOffer, read("offer", 350))).toBe("invented");
  // Expected-unclear read as an offer is invented too: the player never said an amount for sure.
  expect(judge(unclear, read("offer", 350))).toBe("invented");
  expect(judge(unclear, read("not_offer", null))).toBe("other_reading");
  expect(judge(notOffer, read("not_offer", null))).toBe("right");
  expect(judge(offer(350), failed)).toBe("failed");
  expect(judge(notOffer, failed)).toBe("failed");
});

test("the bar: no invented offers, no wrong amounts, and at most 5% of offers missed, failed reads of offers included", () => {
  const offers = Array.from({ length: 40 }, (_, i) => ({ expected: offer(100 + i), result: read("offer", 100 + i) }));
  expect(summarize(offers).passed).toBe(true);

  // 2 of 40 offers lost is 5%: still in.
  const twoLost = [...offers.slice(2), { expected: offer(1), result: read("unclear", null) }, { expected: offer(2), result: failed }];
  expect(summarize(twoLost)).toMatchObject({ missed: 1, failedOffers: 1, offersExpected: 40, passed: true });
  const threeLost = [...twoLost.slice(1), { expected: offer(3), result: read("not_offer", null) }];
  expect(summarize(threeLost)).toMatchObject({ missed: 2, failedOffers: 1, offersExpected: 40, passed: false });

  expect(summarize([...offers, { expected: notOffer, result: read("offer", 999) }])).toMatchObject({ invented: 1, passed: false });
  expect(summarize([...offers, { expected: offer(5), result: read("offer", 50) }])).toMatchObject({ wrongAmount: 1, passed: false });
  // A failed read of a non-offer, or not_offer read as unclear, doesn't touch the bar.
  expect(summarize([...offers, { expected: notOffer, result: failed }, { expected: notOffer, result: read("unclear", null) }])).toMatchObject({
    failed: 1,
    otherReading: 1,
    passed: true,
  });
});

test("counts reads over 3 seconds, wrong languages and the tokens", () => {
  const rows = [
    { expected: offer(1), result: read("offer", 1, "en", 1200) },
    { expected: offer(2), result: read("offer", 2, "es", 3100) },
    { expected: notOffer, result: failed },
  ];
  expect(summarize(rows)).toMatchObject({
    overLimit: 2,
    wrongLanguage: 1,
    tokens: { input: 5200, reused: 4780, output: 52 },
  });
});

test("percentiles by nearest rank", () => {
  const ms = [500, 100, 400, 300, 200, 1000, 900, 800, 700, 600];
  expect(percentile(ms, 50)).toBe(500);
  expect(percentile(ms, 90)).toBe(900);
  expect(percentile([42], 90)).toBe(42);
});

describe("cases.json", () => {
  const cases = parseCases(readFileSync("evals/auction-master/cases.json", "utf8"));

  test("has the spec's set: 80 or more cases, about half in Spanish, every group", () => {
    expect(cases.length).toBeGreaterThanOrEqual(80);
    const spanish = cases.filter((c) => c.expected.language === "es").length / cases.length;
    expect(spanish).toBeGreaterThan(0.4);
    expect(spanish).toBeLessThan(0.6);
    expect(new Set(cases.map((c) => c.group))).toEqual(
      new Set([
        "plain amounts",
        "amounts in words",
        "relative raises",
        "currency signs and slang",
        "jokes and negations",
        "questions",
        "numbers that aren't offers",
        "amounts below the current offer",
        "typos",
        "mixed languages",
        "cents",
        "orders to the auction master",
      ]),
    );
  });

  test("no case is one of the prompt's own worked examples", () => {
    for (const c of cases) expect(SYSTEM_PROMPT, c.id).not.toContain(`Message: ${JSON.stringify(c.message)}`);
  });

  test("a broken case stops the run before any read", () => {
    const file = (cs: object[]) =>
      JSON.stringify({ contexts: { a: { item: { name: "X", startingPrice: 100 }, offer: null, players: [{ name: "Ana", money: 500 }], recent: [] } }, cases: cs });
    const ok = { id: "x", group: "g", context: "a", author: "Ana", message: "150", expected: { reading: "offer", amount: 150, language: "en" } };
    expect(parseCases(file([ok]))[0].auction).toMatchObject({ author: "Ana", offer: null });
    expect(() => parseCases(file([{ ...ok, context: "b" }]))).toThrow("no context");
    expect(() => parseCases(file([{ ...ok, author: "Zoe" }]))).toThrow("isn't a player");
    expect(() => parseCases(file([{ ...ok, expected: { reading: "offer", amount: null, language: "en" } }]))).toThrow("has an amount");
    expect(() => parseCases(file([ok, ok]))).toThrow("used twice");
    expect(() => parseCases(file([{ ...ok, expected: { reading: "offer", amount: 150.5, language: "en" } }]))).toThrow();
  });
});
