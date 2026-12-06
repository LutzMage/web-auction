import type { AuctionBidReply } from "@/lib/events";

// Why the page couldn't even ask: the ack never came back.
export const BID_TIMEOUT = "Couldn't send your offer. Try again.";

// Text for an offer the server refused, or null when it was accepted. `holder`: the offer this page last heard of,
// with its bidder's name. When it matches the offer the server names, we can say who got in first.
export function bidReason(reply: AuctionBidReply, holder?: { offer: number; name: string } | null): string | null {
  if (reply.ok) return null;
  switch (reply.error) {
    case "invalid":
      return "That isn't a valid amount. Write a whole number of dollars, like 150.";
    case "no_seat":
      return "You no longer have a seat in this room.";
    case "not_playing":
      return "You're not playing in this game.";
    case "no_auction":
      return "There's no auction running.";
    case "ended":
      return "Too late: the auction has ended.";
    case "highest":
      return "You already have the highest offer.";
    case "too_low":
      // No offer yet: the least is the starting price. Otherwise someone got in first.
      return reply.offer === null
        ? `Too low: the first offer must be at least $${reply.minimum}, the starting price.`
        : `${holder?.offer === reply.offer ? holder.name : "Someone"} offered more: the offer is now $${reply.offer}. Offer at least $${reply.minimum}.`;
    case "too_much":
      return `You can't offer that much: you have $${reply.money}.`;
  }
}
