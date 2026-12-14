// The Socket.IO contract, shared by server.ts, src/server/ and the pages. Browser-safe.
import { z } from "zod";

/**
 * One family's cards a player holds in a game. `bonus`: what the family adds to their points: 0 for 1 card, then
 * +20, +50 and +100 for 2, 3 and 4. Lists of these are sorted by most cards first, then family name A to Z.
 */
export type FamilyCards = { family: string; count: number; bonus: number };
/**
 * A seated player's place in the running game.
 * - playing: can be marked and can bid.
 * - done: has 4 cards. Watches the rest of the game.
 * - out: can't pay the starting price of any unsold card. Permanent: money only goes down.
 * - watching: not in this game: joined during it, or was banned from it. Plays the next one.
 */
export type PlayerStatus = "playing" | "done" | "out" | "watching";
/**
 * A seated player's tab in the room's call (spec 006). `id` is that tab's callId, what call:signal's `to` and
 * `from` name. `camera` and `mic`: whether they're on, as the tab last reported them with call:media. The server
 * never reports `mic` on during a mute.
 */
export type MemberCall = { id: string; camera: boolean; mic: boolean };
/**
 * `mutedUntil`: when the player's mute ends (ISO 8601, server time), or null. A mute ends without an event: compare with the clock.
 * In the running game: `money` (whole dollars), `points` (card points plus family bonuses, as they stand now) and
 * `families` (the cards they've bought). All three null when no game runs, and for a player watching it.
 * `status`: null only when no game runs.
 * `call`: their tab in the room's call, or null when they have no tab in it.
 */
export type Member = {
  userId: string;
  name: string;
  isMaster: boolean;
  online: boolean;
  mutedUntil: string | null;
  money: number | null;
  points: number | null;
  families: FamilyCards[] | null;
  status: PlayerStatus | null;
  call: MemberCall | null;
};
/**
 * A stored chat message. `id` is the server's order: sort by it, never by arrival. `sentAt` is the server's time, ISO 8601.
 * `from`: "player" for a player's message (`userId` is the author), "auction_master" for an auction master line
 * (spec 005): `userId` is null and `name` is "Auction master".
 */
export type ChatMessage =
  | { id: number; from: "player"; userId: string; name: string; body: string; sentAt: string }
  | { id: number; from: "auction_master"; userId: null; name: string; body: string; sentAt: string };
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
 * - running: `offer` is the current offer, held by `bidder`; both null until the first offer. `offerFrom`: where the
 *   current offer came from, "chat" (read by the auction master) or "bid_box" (the bid box or /bid); null with no
 *   offer. `reading`: true while the countdown has ended but the sale waits for messages still being read (each
 *   for at most 3 seconds from its arrival); show "Reading the last messages…" instead of 0. If the countdown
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
      offerFrom: "chat" | "bid_box" | null;
      reading: boolean;
      endsAt: number;
      serverNow: number;
    }
  | { status: "sold"; id: string; item: AuctionItem; buyer: AuctionPlayer; price: number }
  | { status: "none" };
/**
 * One ranked player in a finished game: everyone who played, those who left included; banned players aren't ranked.
 * `place`: 1 is the winner. More points rank first, and a tie on points goes to more money left. Players tied on
 * both share the place, and the next place skips (1, 1, 3): several players can have place 1.
 * `decidedByMoney`: another ranked player has the same points but a different place, so money settled the order
 * between them. False for a shared place.
 */
export type GameResult = {
  userId: string;
  name: string;
  place: number;
  points: number;
  money: number;
  families: FamilyCards[];
  decidedByMoney: boolean;
};
/**
 * The room's game, in game:state and the snapshot. Times are ms since the epoch on the server's clock, as in
 * AuctionState: keep offset = serverNow - Date.now() when it arrives.
 * - none: no game has finished or runs in this room, or its last game was abandoned (the room closed mid-game).
 * - running: `turn` is the turn being played (1 first), or during a break the one that just ended. `cardsLeft`:
 *   cards not sold in this game, the one up for auction included (34 on turn 1). `breakEndsAt`: during a break,
 *   when the next turn starts by itself; null during a turn.
 * - finished: the room's last game, when none runs. `results`: the ranking, by place, then name A to Z.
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
 * not_playing: their status isn't "playing": no game runs, or they're watching, done, out of money or banned.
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
/**
 * Checked in this order. not_master: the caller isn't this room's master (or has no seat). no_auction: no auction
 * runs in their room (a break, no game), or its countdown has ended and the sale is due. not_from_chat: the current
 * offer came from the bid box, or there's none.
 */
export type AuctionCancelError = "not_master" | "no_auction" | "not_from_chat";
export type AuctionCancelReply = { ok: true } | { ok: false; error: AuctionCancelError };

/**
 * not_call_tab: this tab doesn't hold its player's call (another tab of theirs does, or it has no seat).
 * muted: `mic` was true during the player's mute; `mutedUntil` is when it ends, ISO 8601 like Member.mutedUntil.
 * invalid: the payload isn't { camera: boolean, mic: boolean }.
 */
export type CallMediaReply =
  | { ok: true }
  | { ok: false; error: "not_call_tab" | "invalid" }
  | { ok: false; error: "muted"; mutedUntil: string };
/** A WebRTC offer or answer (perfect negotiation also allows a rollback), as RTCSessionDescriptionInit. */
export type CallDescription = z.infer<typeof CallDescriptionPayload>;
/** One address candidate, as RTCIceCandidateInit. Never null: the end-of-candidates null isn't sent. */
export type CallCandidate = z.infer<typeof CallCandidatePayload>;
/** What a tab sends: `to` is the receiving call tab's id (Member.call.id). */
export type CallSignalOut = z.infer<typeof CallSignalPayload>;
/** What a call tab receives: `from` is the sending call tab's id, set by the server. */
export type CallSignalIn = { from: string; description: CallDescription } | { from: string; candidate: CallCandidate };

export interface ClientToServerEvents {
  // callId: a random id (crypto.randomUUID()) the tab makes when it loads and keeps across reconnects. fresh: true
  // on the tab's first room:enter, false on reconnects. The tab takes its player's call if it's fresh, already
  // holds the call, or the tab that held it is gone; the older tab then gets call:moved.
  "room:enter": (payload: { code: string; callId: string; fresh: boolean }, ack: (reply: EnterReply) => void) => void;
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
  // With the auction master on, it waits its turn behind chat messages that arrived first and are still being read
  // (each for at most 3 seconds), so the reply can take that long. It's on time if it arrived before the end.
  "auction:bid": (payload: { amount: number }, ack: (reply: AuctionBidReply) => void) => void;
  // No payload. The room master undoes the current offer while it came from the chat: the offer it replaced is
  // current again (or none), and the countdown restarts at 10 seconds. On success the whole room gets auction:state
  // (offerFrom follows the restored offer) and, with the auction master on, its line in chat:message. A refusal
  // reaches only the caller and changes nothing.
  "auction:cancel": (ack: (reply: AuctionCancelReply) => void) => void;
  // The call tab's camera and microphone, after each change and again after a reconnect. On success the room gets
  // room:members with the new `call`. A refusal reaches only the caller and changes nothing.
  "call:media": (payload: { camera: boolean; mic: boolean }, ack: (reply: CallMediaReply) => void) => void;
  // No payload. Use the call here: this tab becomes its player's call tab, and the one that held it gets call:moved.
  "call:here": (ack: (reply: { ok: true }) => void) => void;
  // Relayed to one call tab in the same room, from a call tab. No ack: a signal that fails a check is dropped.
  "call:signal": (payload: CallSignalOut) => void;
}

export interface ServerToClientEvents {
  "room:members": (payload: RoomPeople) => void;
  // Players' messages, and the auction master's lines (from: "auction_master") to the whole room.
  "chat:message": (message: ChatMessage) => void;
  // To the room on every turn start, accepted offer and sale, and when the sale starts waiting for reads (reading).
  "auction:state": (state: AuctionState) => void;
  // To the room on every game start, turn start, sale (the break begins) and end. Each also sends auction:state
  // and room:members, since money and cards may have changed.
  "game:state": (state: GameState) => void;
  // To one call tab: another call tab's offer, answer or address candidate.
  "call:signal": (signal: CallSignalIn) => void;
  // To the tab that held its player's call, when a newer tab took it: stop the camera and microphone, play nothing.
  "call:moved": () => void;
}

export const MESSAGE_MAX_LENGTH = 500;

// What clients send is untrusted: the server parses every payload with these before using it.
export const RoomEnterPayload = z.object({ code: z.string().max(32), callId: z.uuid(), fresh: z.boolean() });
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

export const CallMediaPayload = z.object({ camera: z.boolean(), mic: z.boolean() });
// Only the fields WebRTC needs (Zod drops the rest), each capped, so a page can't push large blobs through the relay.
// "pranswer" is there so the DOM's RTCSessionDescription(Init) fits the type; perfect negotiation never sends it.
export const CallDescriptionPayload = z.object({
  type: z.enum(["offer", "answer", "pranswer", "rollback"]),
  sdp: z.string().max(20_000).optional(),
});
export const CallCandidatePayload = z.object({
  candidate: z.string().max(1_000),
  sdpMid: z.string().max(64).nullable().optional(),
  sdpMLineIndex: z.int().min(0).max(1_000).nullable().optional(),
  usernameFragment: z.string().max(256).nullable().optional(),
});
export const CallSignalPayload = z.union([
  z.object({ to: z.uuid(), description: CallDescriptionPayload }),
  z.object({ to: z.uuid(), candidate: CallCandidatePayload }),
]);
