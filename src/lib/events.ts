// The Socket.IO contract, shared by server.ts, src/server/ and the pages. Browser-safe.
import { z } from "zod";

/**
 * `mutedUntil`: when the player's mute ends (ISO 8601, server time), or null. A mute ends without an event: compare with the clock.
 * `money`: their money in this room, whole dollars. `items`: how many items they've bought in this room.
 */
export type Member = {
  userId: string;
  name: string;
  isMaster: boolean;
  online: boolean;
  mutedUntil: string | null;
  money: number;
  items: number;
};
/** A stored chat message. `id` is the server's order: sort by it, never by arrival. `sentAt` is the server's time, ISO 8601. */
export type ChatMessage = { id: number; userId: string; name: string; body: string; sentAt: string };
/** A player banned from the room. Every page gets the list; only the room master's page shows it. */
export type BannedPlayer = { userId: string; name: string };
/** The room's people: members in seat order, bans oldest first. room:members and the snapshot carry the same. */
export type RoomPeople = { members: Member[]; bans: BannedPlayer[] };
/** What goes up for auction. Its picture is /items/<id>.webp. Amounts are whole dollars. */
export type AuctionItem = { id: string; name: string; family: string; startingPrice: number };
/** A player named by an auction, with their name: they may have left the room since. */
export type AuctionPlayer = { userId: string; name: string };
/**
 * The room's auction, in auction:state and the snapshot.
 * - running: `offer` is the current offer, held by `bidder`; both null until the first offer. If the countdown
 *   ends with no offer, `marked` buys at item.startingPrice (the forced bid). `endsAt` and `serverNow` are ms since the epoch on the server's clock: keep offset = serverNow - Date.now()
 *   when it arrives, and show endsAt - (Date.now() + offset). endsAt can already be past while the sale closes.
 * - sold: no auction runs; the room's last sale. `id` is that auction's id.
 * - none: no auction has run in this room yet.
 */
export type AuctionState =
  | {
      status: "running";
      id: string;
      item: AuctionItem;
      marked: AuctionPlayer;
      offer: number | null;
      bidder: AuctionPlayer | null;
      endsAt: number;
      serverNow: number;
    }
  | { status: "sold"; id: string; item: AuctionItem; buyer: AuctionPlayer; price: number }
  | { status: "none" };
// messages are the room's last 50, oldest first
export type RoomSnapshot = RoomPeople & { code: string; messages: ChatMessage[]; auction: AuctionState };
export type EnterError = "not_found" | "closed" | "no_seat";
export type EnterReply = { ok: true; snapshot: RoomSnapshot } | { ok: false; error: EnterError };
export type ChatSendError = "invalid" | "rate_limited" | "no_seat" | "muted";
export type ChatSendReply =
  | { ok: true; message: ChatMessage }
  | { ok: false; error: Exclude<ChatSendError, "muted"> }
  | { ok: false; error: "muted"; mutedUntil: string };
/**
 * The reply to every room master tool: hand over, mute, unmute, ban and unban.
 * not_master: the caller isn't this room's master (checked first, whoever the target is).
 * no_target: the player acted on holds no seat in the room (for unban: isn't banned from it).
 * invalid: a bad payload, or acting on yourself.
 */
export type ModerationError = "not_master" | "no_target" | "invalid";
export type ModerationReply = { ok: true } | { ok: false; error: ModerationError };
/**
 * Checked in this order. not_master: the caller isn't this room's master (or has no seat). running: an
 * auction runs (or is closing). too_few_players: fewer than 2 seated. no_items: every item is sold in this
 * room. nobody_can_pay: no seated player has the starting price of any item left.
 */
export type AuctionStartError = "not_master" | "running" | "too_few_players" | "no_items" | "nobody_can_pay";
export type AuctionStartReply = { ok: true } | { ok: false; error: AuctionStartError };
/**
 * Checked in this order. invalid: `amount` isn't a positive whole number. no_seat: the bidder holds no seat.
 * no_auction: none runs in their room. ended: it arrived at or after the end, by the server's clock (or the
 * sale is closing). highest: the bidder already holds the current offer. too_low: below `minimum`. too_much:
 * above the bidder's money.
 */
export type AuctionBidError = "invalid" | "no_seat" | "no_auction" | "ended" | "highest" | "too_low" | "too_much";
export type AuctionBidReply =
  | { ok: true }
  | { ok: false; error: Exclude<AuctionBidError, "too_low" | "too_much"> }
  // offer: the current offer, null before the first. minimum: the least the server accepts now: the starting
  // price before the first offer, else the current offer + $1.
  | { ok: false; error: "too_low"; offer: number | null; minimum: number }
  | { ok: false; error: "too_much"; money: number };

export interface ClientToServerEvents {
  "room:enter": (payload: { code: string }, ack: (reply: EnterReply) => void) => void;
  "chat:send": (payload: { body: string }, ack: (reply: ChatSendReply) => void) => void;
  // On success the whole room, the caller included, gets room:members with the new isMaster.
  "room:transfer": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  // 5 minutes from now, muted or not. On success the room gets room:members with the target's mutedUntil.
  "room:mute": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  "room:unmute": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  // Frees the target's seat and keeps them out until unbanned. The room, the target's tabs included, gets
  // room:members without them and with them in bans; then their tabs leave the room.
  "room:ban": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  // Only lets them join again by code; it gives no seat back.
  "room:unban": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  // No payload: socket.emitWithAck("auction:start"). On success the whole room, the caller included, gets
  // auction:state with the running auction. A refusal reaches only the caller.
  "auction:start": (ack: (reply: AuctionStartReply) => void) => void;
  // An offer in the bidder's room. On success the whole room, the bidder included, gets auction:state with the
  // new offer, bidder and endsAt (10 seconds from now). A refusal reaches only the bidder and changes nothing.
  "auction:bid": (payload: { amount: number }, ack: (reply: AuctionBidReply) => void) => void;
}

export interface ServerToClientEvents {
  "room:members": (payload: RoomPeople) => void;
  "chat:message": (message: ChatMessage) => void;
  // To the room on every start, accepted offer and sale. A sale also sends room:members, since money and items changed.
  "auction:state": (state: AuctionState) => void;
}

export const MESSAGE_MAX_LENGTH = 500;

// What clients send is untrusted: the server parses every payload with these before using it.
export const RoomEnterPayload = z.object({ code: z.string().max(32) });
// The player a room master tool acts on.
export const TargetPayload = z.object({ userId: z.uuid() });
// Whole dollars. z.int() also refuses NaN, Infinity and anything past the safe integer range.
export const AuctionBidPayload = z.object({ amount: z.int().positive() });
// Zod counts UTF-16 units, never fewer than the database CHECK's char_length, so a body that passes here
// always fits. Postgres text can't hold NUL, which would fail the insert instead of answering "invalid".
export const ChatSendPayload = z.object({
  body: z
    .string()
    .trim()
    .min(1)
    .max(MESSAGE_MAX_LENGTH)
    .refine((s) => !s.includes("\0")),
});
