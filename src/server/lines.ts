// The auction master's lines (spec 005): fixed templates in English and Spanish, filled in by the server. Writing
// one costs no model request.
import type { AuctionBidReply } from "@/lib/events";

export type Language = "en" | "es";
export type LineEvent =
  | { kind: "accepted"; name: string; amount: number }
  | { kind: "too_low"; name: string; minimum: number }
  | { kind: "too_much"; name: string; money: number }
  | { kind: "highest"; name: string }
  | { kind: "too_late"; name: string }
  | { kind: "unclear"; name: string }
  | { kind: "cant_read" };

export function line(e: LineEvent, language: Language): string {
  const es = language === "es";
  switch (e.kind) {
    case "accepted":
      return es ? `${e.name}, $${e.amount} va. ¡10 segundos!` : `${e.name}, $${e.amount} is in. 10 seconds!`;
    case "too_low":
      return es ? `${e.name}, la oferta tiene que ser de al menos $${e.minimum}.` : `${e.name}, the offer has to be at least $${e.minimum}.`;
    case "too_much":
      return es ? `${e.name}, eso es más de lo que tienes ($${e.money}).` : `${e.name}, that's more than you have ($${e.money}).`;
    case "highest":
      return es ? `${e.name}, ya tienes la oferta más alta.` : `${e.name}, you already have the highest offer.`;
    case "too_late":
      return es ? `${e.name}, tarde: la subasta ya cerró.` : `${e.name}, too late: the auction is closed.`;
    case "unclear":
      return es
        ? `${e.name}, no te entendí. Repite el monto o usa la caja de ofertas.`
        : `${e.name}, I didn't get that. Say the amount again, or use the bid box.`;
    case "cant_read":
      return es ? "Ahora no puedo leer ofertas. Usen la caja de ofertas." : "I can't read offers right now. Use the bid box.";
  }
}

/** The line for an offer from the chat that the bid box's checks refused, or null when the spec has none. */
export function refusalLine(refused: Extract<AuctionBidReply, { ok: false }>, name: string): LineEvent | null {
  switch (refused.error) {
    case "too_low":
      return { kind: "too_low", name, minimum: refused.minimum };
    case "too_much":
      return { kind: "too_much", name, money: refused.money };
    case "highest":
      return { kind: "highest", name };
    // Late by its arrival time, or the auction it was read for has closed since.
    case "ended":
    case "no_auction":
      return { kind: "too_late", name };
    // The author left or stopped playing while it was read (or a payload the reader can't produce).
    default:
      return null;
  }
}
