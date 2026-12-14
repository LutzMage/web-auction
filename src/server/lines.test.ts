import { expect, test } from "vitest";
import { line, refusalLine } from "./lines";

test("each verdict's line, in the spec's words, in English and Spanish", () => {
  const cases = [
    [{ kind: "accepted", name: "Ana", amount: 150 }, "Ana, $150 is in. 10 seconds!", "Ana, $150 va. ¡10 segundos!"],
    [{ kind: "too_low", name: "Ana", minimum: 151 }, "Ana, the offer has to be at least $151.", "Ana, la oferta tiene que ser de al menos $151."],
    [{ kind: "too_much", name: "Ana", money: 120 }, "Ana, that's more than you have ($120).", "Ana, eso es más de lo que tienes ($120)."],
    [{ kind: "highest", name: "Ana" }, "Ana, you already have the highest offer.", "Ana, ya tienes la oferta más alta."],
    [{ kind: "too_late", name: "Ana" }, "Ana, too late: the auction is closed.", "Ana, tarde: la subasta ya cerró."],
    [
      { kind: "unclear", name: "Ana" },
      "Ana, I didn't get that. Say the amount again, or use the bid box.",
      "Ana, no te entendí. Repite el monto o usa la caja de ofertas.",
    ],
    [{ kind: "cant_read" }, "I can't read offers right now. Use the bid box.", "Ahora no puedo leer ofertas. Usen la caja de ofertas."],
  ] as const;
  for (const [event, en, es] of cases) {
    expect(line(event, "en")).toBe(en);
    expect(line(event, "es")).toBe(es);
  }
});

test("a refused offer from the chat gets the matching line; a refusal the spec has no line for gets none", () => {
  expect(refusalLine({ ok: false, error: "too_low", minimum: 451, offer: 450 }, "Ana")).toEqual({ kind: "too_low", name: "Ana", minimum: 451 });
  expect(refusalLine({ ok: false, error: "too_much", money: 300 }, "Ana")).toEqual({ kind: "too_much", name: "Ana", money: 300 });
  expect(refusalLine({ ok: false, error: "highest" }, "Ana")).toEqual({ kind: "highest", name: "Ana" });
  // Too late by its arrival, or the auction it was for has closed.
  expect(refusalLine({ ok: false, error: "ended" }, "Ana")).toEqual({ kind: "too_late", name: "Ana" });
  expect(refusalLine({ ok: false, error: "no_auction" }, "Ana")).toEqual({ kind: "too_late", name: "Ana" });
  // The author left or can't play any more since the message arrived: nothing to say to the room.
  expect(refusalLine({ ok: false, error: "no_seat" }, "Ana")).toBeNull();
  expect(refusalLine({ ok: false, error: "not_playing" }, "Ana")).toBeNull();
});
