// The Socket.IO contract, shared by server.ts, src/server/ and the pages. Browser-safe.
import { z } from "zod";

/**
 * `mutedUntil`: when the player's mute ends (ISO 8601, server time), or null. A mute ends without an event: compare with the clock.
 * `money`: their money in the running game, whole dollars. `items`: how many cards they've bought in it.
 * Both null when no game runs, or for a seated player who isn't in the running game.
 */
export type Member = {
  userId: string;
  name: string;
  isMaster: boolean;
  online: boolean;
  mutedUntil: string | null;
  money: number | null;
  items: number | null;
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
/** One player's result in a finished game. Not filled yet: scoring comes next, with cards per family. */
export type GameResult = { userId: string; name: string; place: number; points: number; money: number };
/**
 * The room's game, in game:state and the snapshot. Times are ms since the epoch on the server's clock, as in
 * AuctionState: keep offset = serverNow - Date.now() when it arrives.
 * - none: no game has finished or runs in this room.
 * - running: `turn` is the turn being played (1 first), or during a break the one that just ended. `cardsLeft`:
 *   cards not sold in this game, the one up for auction included (34 on turn 1). `breakEndsAt`: during a break,
 *   when the next turn starts by itself; null during a turn.
 * - finished: the room's last game, when none runs. `results`: the ranking, best first; empty for now.
 */
export type GameState =
  | { status: "none" }
  | { status: "running"; id: string; turn: number; cardsLeft: number; breakEndsAt: number | null; serverNow: number }
  | { status: "finished"; id: string; results: GameResult[] };
// messages are the room's last 50, oldest first
export type RoomSnapshot = RoomPeople & { code: string; messages: ChatMessage[]; auction: AuctionState; game: GameState };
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
 * Checked in this order. not_master: the caller isn't this room's master (or has no seat). running: a game
 * already runs in the room. too_few_players: fewer than 2 seated.
 */
export type GameStartError = "not_master" | "running" | "too_few_players";
export type GameStartReply = { ok: true } | { ok: false; error: GameStartError };
/**
 * not_master: as for game:start. no_break: nothing to cut short: a turn is running, no game is, or the next
 * turn has just started by itself.
 */
export type GameNextError = "not_master" | "no_break";
export type GameNextReply = { ok: true } | { ok: false; error: GameNextError };
/**
 * Checked in this order. invalid: `amount` isn't a positive whole number. no_seat: the bidder holds no seat.
 * not_playing: they aren't playing in the room's game (no game runs, or they joined during it).
 * no_auction: none runs in their room (a break). ended: it arrived at or after the end, by the server's clock (or the
 * sale is closing). highest: the bidder already holds the current offer. too_low: below `minimum`. too_much:
 * above the bidder's money.
 */
export type AuctionBidError =
  | "invalid"
  | "no_seat"
  | "not_playing"
  | "no_auction"
  | "ended"
  | "highest"
  | "too_low"
  | "too_much";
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
  // No payload: socket.emitWithAck("game:start"). Every seated player joins with $800, and turn 1 starts at once.
  // On success the whole room gets game:state, auction:state and room:members. A refusal reaches only the caller.
  "game:start": (ack: (reply: GameStartReply) => void) => void;
  // No payload. Ends the break now: the next turn starts, and the room gets game:state and auction:state.
  "game:next": (ack: (reply: GameNextReply) => void) => void;
  // An offer in the bidder's room. On success the whole room, the bidder included, gets auction:state with the
  // new offer, bidder and endsAt (10 seconds from now). A refusal reaches only the bidder and changes nothing.
  "auction:bid": (payload: { amount: number }, ack: (reply: AuctionBidReply) => void) => void;
}

export interface ServerToClientEvents {
  "room:members": (payload: RoomPeople) => void;
  "chat:message": (message: ChatMessage) => void;
  // To the room on every turn start, accepted offer and sale.
  "auction:state": (state: AuctionState) => void;
  // To the room on every game start, turn start, sale (the break begins) and end. Each also sends auction:state
  // and room:members, since money and cards may have changed.
  "game:state": (state: GameState) => void;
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
