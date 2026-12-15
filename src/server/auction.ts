import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { gamePlayers, games, items, roomMembers, rooms, sales, users } from "@/db/schema";
import type { AuctionBidReply, AuctionCancelReply, AuctionState } from "@/lib/events";
import { redis } from "@/lib/redis";
import { activePlayers, endGame, lockAsMaster } from "./game";
import { pendingSince } from "./offer-queue";

export const AUCTION_MS = 10_000;
export const BREAK_MS = 30_000;
// A room's running auction (one turn of its game), as a hash of AuctionFields. In Redis like the grace
// deadlines: it outlives a dev server restart, and the sweep picks it up again.
export const auctionKey = (roomId: string) => `auction:${roomId}`;
// The offers the current one replaced, oldest first, so Cancel last offer can walk back (spec 005). Each entry is
// a JSON array: [offer, bidderId, bidderName, offerFrom]. It lives and dies with the auction hash.
export const offersKey = (roomId: string) => `auction-offers:${roomId}`;
// Room ids scored by when their countdown ends (ms since the epoch), so the sweep finds the overdue ones.
export const AUCTION_ENDS_KEY = "auction-ends";
// Room ids scored by when their break ends and the next turn starts. The game itself lives in PostgreSQL.
export const TURN_STARTS_KEY = "turn-starts";

/** What a turn writes when it opens. offer, bidderId, bidderName and offerFrom stay absent until the first offer. */
export type AuctionFields = {
  id: string;
  gameId: string;
  turn: number;
  itemId: string;
  itemName: string;
  itemFamily: string;
  startingPrice: number;
  markedId: string;
  markedName: string;
  endsAt: number;
};

// KEYS: the auction hash, auction-ends. ARGV: room id, end time, then the hash's field/value pairs.
// SET NX for a hash: a room that already has an auction gets nothing written.
const OPEN = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], unpack(ARGV, 3))
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
return 1`;

// KEYS: the auction hash, auction-ends. ARGV: now, room id, the oldest pending arrival ('' for none).
// Marks an overdue auction closing and returns its fields. The end time is checked in the same script that
// marks it, so an offer (which refuses a closing auction) can't land between the check and the close.
// 'held' while a chat message or bid box offer that arrived before the end is still pending (spec 005): it may
// be an offer on time. Claiming again is harmless: a repeat close finds the sale already recorded.
const CLAIM = `
local endsAt = redis.call('HGET', KEYS[1], 'endsAt')
if not endsAt then redis.call('ZREM', KEYS[2], ARGV[2]) return nil end
if tonumber(endsAt) > tonumber(ARGV[1]) then return nil end
if ARGV[3] ~= '' and tonumber(ARGV[3]) < tonumber(endsAt) then return 'held' end
redis.call('HSET', KEYS[1], 'closing', '1')
return redis.call('HGETALL', KEYS[1])`;

// KEYS: the auction hash, auction-ends, turn-starts, the offers list. ARGV: room id, auction id, when the break
// ends ('' for none).
// Drops the auction and starts the break in one step, so a crash leaves one or the other, never neither. Only
// if the hash is still this auction: a slow close must never drop a turn the room started since.
const DONE = `
local id = redis.call('HGET', KEYS[1], 'id')
if id and id ~= ARGV[2] then return 0 end
redis.call('DEL', KEYS[1], KEYS[4])
redis.call('ZREM', KEYS[2], ARGV[1])
if ARGV[3] ~= '' then redis.call('ZADD', KEYS[3], ARGV[3], ARGV[1]) end
return 1`;

// KEYS: the auction hash, auction-ends, the offers list. ARGV: room id, now, AUCTION_MS, amount, money, bidder id, bidder name,
// the auction id the caller read before the money, when the offer arrived, where it came from (chat or bid_box).
// Two clocks (spec 005): on time by its arrival, and the countdown restarts from now, when it's accepted. A bid
// box offer passes the same time for both.
// Checks and applies one offer, in the spec's order. Redis runs one script at a time, so two offers at the same
// moment apply in turn: the second sees the first and must beat it. Returns {'ok'} or {error, ...extras}.
const BID = `
local a = redis.call('HMGET', KEYS[1], 'id', 'endsAt', 'closing', 'bidderId', 'offer', 'startingPrice', 'bidderName', 'offerFrom')
if not a[1] then return {'no_auction'} end
local now = tonumber(ARGV[2])
-- Another id: the auction this offer was for has closed and the next one started. Closing: the sweep claimed it.
if a[1] ~= ARGV[8] or a[3] or tonumber(ARGV[9]) >= tonumber(a[2]) then return {'ended'} end
if a[4] == ARGV[6] then return {'highest'} end
local minimum = a[5] and tonumber(a[5]) + 1 or tonumber(a[6])
if tonumber(ARGV[4]) < minimum then return {'too_low', tostring(minimum), a[5] or ''} end
if tonumber(ARGV[4]) > tonumber(ARGV[5]) then return {'too_much'} end
local endsAt = now + tonumber(ARGV[3])
-- The offer this one replaces, for Cancel last offer. An offer from before spec 005 came from the bid box.
if a[5] then redis.call('RPUSH', KEYS[3], cjson.encode({a[5], a[4], a[7], a[8] or 'bid_box'})) end
redis.call('HSET', KEYS[1], 'offer', ARGV[4], 'bidderId', ARGV[6], 'bidderName', ARGV[7], 'offerFrom', ARGV[10], 'endsAt', endsAt)
redis.call('ZADD', KEYS[2], endsAt, ARGV[1])
return {'ok'}`;

// KEYS: the auction hash, auction-ends, the offers list. ARGV: room id, now, AUCTION_MS.
// Cancel last offer (spec 005): the offer the current one replaced is current again, or none, and the countdown
// restarts. One script, like BID: Redis runs one at a time, so a cancel and an offer at the same moment apply in
// turn and the list always matches the hash. Refused once the countdown has ended: the sale is due.
// Returns {error} or {'ok', cancelled offer, its bidder's name, the restored entry or ''}.
const CANCEL = `
local a = redis.call('HMGET', KEYS[1], 'id', 'endsAt', 'closing', 'offer', 'bidderName', 'offerFrom')
local now = tonumber(ARGV[2])
if not a[1] or a[3] or now >= tonumber(a[2]) then return {'no_auction'} end
if not a[4] or a[6] ~= 'chat' then return {'not_from_chat'} end
local endsAt = now + tonumber(ARGV[3])
local prev = redis.call('RPOP', KEYS[3])
if prev then
  local p = cjson.decode(prev)
  redis.call('HSET', KEYS[1], 'offer', p[1], 'bidderId', p[2], 'bidderName', p[3], 'offerFrom', p[4], 'endsAt', endsAt)
else
  redis.call('HDEL', KEYS[1], 'offer', 'bidderId', 'bidderName', 'offerFrom')
  redis.call('HSET', KEYS[1], 'endsAt', endsAt)
end
redis.call('ZADD', KEYS[2], endsAt, ARGV[1])
return {'ok', a[4], a[5], prev or ''}`;

type BidResult = { ok: true; roomId: string } | Extract<AuctionBidReply, { ok: false }>;

export type OfferFrom = "chat" | "bid_box";

function runningState(a: Record<string, string>, now: number, pending: number | null): AuctionState {
  const endsAt = Number(a.endsAt);
  return {
    status: "running",
    id: a.id,
    item: { id: a.itemId, name: a.itemName, family: a.itemFamily, startingPrice: Number(a.startingPrice) },
    marked: { userId: a.markedId, name: a.markedName },
    offer: a.offer ? Number(a.offer) : null,
    bidder: a.bidderId ? { userId: a.bidderId, name: a.bidderName } : null,
    // An auction from before spec 005 has offers without a source: they came from the bid box.
    offerFrom: a.offer ? ((a.offerFrom as OfferFrom | undefined) ?? "bid_box") : null,
    // The countdown has ended and the sale waits for an arrival from before the end (see CLAIM).
    reading: now >= endsAt && pending !== null && pending < endsAt,
    endsAt,
    serverNow: now,
  };
}

/** Writes the turn's auction, unless the room already has one. True when written. */
export async function openAuction(roomId: string, auction: AuctionFields): Promise<boolean> {
  const fields = Object.entries(auction).flat();
  return (await redis.eval(OPEN, 2, auctionKey(roomId), AUCTION_ENDS_KEY, roomId, auction.endsAt, ...fields)) === 1;
}

/**
 * An offer of `amount` (a positive whole number, already checked) by the player, in their room's auction. On time
 * if it arrived (`arrivedAt`) before the end; accepted at `now`, it becomes the current offer and the countdown
 * restarts at AUCTION_MS from `now`. `from` says where it came from: the bid box, or a message read in the chat.
 */
export async function placeBid(
  userId: string,
  amount: number,
  now = Date.now(),
  arrivedAt = now,
  from: OfferFrom = "bid_box",
): Promise<BidResult> {
  // The seat, and the room's running game.
  const [seat] = await db
    .select({ roomId: roomMembers.roomId, name: users.name, gameId: games.id })
    .from(roomMembers)
    .innerJoin(users, eq(users.id, roomMembers.userId))
    .leftJoin(games, and(eq(games.roomId, roomMembers.roomId), eq(games.status, "running")))
    .where(and(eq(roomMembers.userId, userId), isNull(roomMembers.leftAt)));
  if (!seat) return { ok: false, error: "no_seat" };

  // Which auction, then the player's place and money, in that order. Money and cards only change when a sale
  // closes, and a sale ends the auction it belongs to. So if the script still finds this auction running, no sale
  // has happened since they were read. Reading them first could pair the money from before the last sale with the
  // next auction.
  const auctionId = await redis.hget(auctionKey(seat.roomId), "id");
  const player = seat.gameId ? (await activePlayers(db, seat.gameId)).find((p) => p.userId === userId) : undefined;
  if (!player) return { ok: false, error: "not_playing" }; // watching, done, out of money, banned, or no game
  if (!auctionId) return { ok: false, error: "no_auction" };

  const [result, ...extras] = (await redis.eval(
    BID,
    3,
    auctionKey(seat.roomId),
    AUCTION_ENDS_KEY,
    offersKey(seat.roomId),
    seat.roomId,
    now,
    AUCTION_MS,
    amount,
    player.money,
    userId,
    seat.name,
    auctionId,
    arrivedAt,
    from,
  )) as string[];
  switch (result) {
    case "ok":
      return { ok: true, roomId: seat.roomId };
    case "too_low":
      return { ok: false, error: "too_low", minimum: Number(extras[0]), offer: extras[1] === "" ? null : Number(extras[1]) };
    case "too_much":
      return { ok: false, error: "too_much", money: player.money };
    default:
      return { ok: false, error: result as "no_auction" | "ended" | "highest" };
  }
}

/**
 * Closes the room's auction if its countdown ended by `now`: the highest offer buys the card. Then the break
 * begins, ending BREAK_MS from `now`, or the game ends if fewer than 2 players can still play. True when the sale
 * is recorded (by this call or an earlier one) and the auction has left Redis. "held" (truthy: check it first)
 * when `pending`, the room's oldest arrival still being read or waiting its turn, came before the end.
 */
export async function closeAuction(roomId: string, now = Date.now(), pending: number | null = null): Promise<boolean | "held"> {
  const claimed = (await redis.eval(CLAIM, 2, auctionKey(roomId), AUCTION_ENDS_KEY, now, roomId, pending ?? "")) as
    | string[]
    | "held"
    | null;
  if (claimed === "held") return "held";
  if (!claimed) return false;
  const a: Record<string, string> = {};
  for (let i = 0; i < claimed.length; i += 2) a[claimed[i]] = claimed[i + 1];
  // With no offer, the forced bid: the marked player buys at the starting price, even if they've left since.
  const buyerId = a.bidderId ?? a.markedId;
  const price = Number(a.offer ?? a.startingPrice);

  const outcome = await db.transaction(async (tx) => {
    // The room's row lock orders the sale against a leave that closes the room: a closed room sells nothing.
    const [room] = await tx.select({ closedAt: rooms.closedAt }).from(rooms).where(eq(rooms.id, roomId)).for("update");
    if (room.closedAt) return "closed";
    // The auction's id is the key, so a repeat (a crash after the commit, two sweeps) inserts nothing.
    const [sale] = await tx
      .insert(sales)
      .values({ id: a.id, gameId: a.gameId, roomId, itemId: a.itemId, buyerId, markedId: a.markedId, price })
      .onConflictDoNothing()
      .returning({ id: sales.id });
    // In SQL, not read-then-write: the CHECK on money rejects an overdraft and rolls the sale back.
    if (sale) {
      await tx
        .update(gamePlayers)
        .set({ money: sql`${gamePlayers.money} - ${price}` })
        .where(and(eq(gamePlayers.gameId, a.gameId), eq(gamePlayers.userId, buyerId)));
    }
    // The end rule, in the sale's transaction: a game never ends without its last sale, or sells after it ended.
    // A repeat close runs it again, and endGame writes nothing the second time.
    if ((await activePlayers(tx, a.gameId)).length < 2) {
      await endGame(tx, a.gameId);
      return "ended";
    }
    return "sold";
  });
  // Only after the commit: a crash before this leaves the auction in Redis, and the next sweep closes it again.
  // A break only when the game goes on.
  const breakEnd = outcome === "sold" ? now + BREAK_MS : "";
  await redis.eval(DONE, 4, auctionKey(roomId), AUCTION_ENDS_KEY, TURN_STARTS_KEY, offersKey(roomId), roomId, a.id, breakEnd);
  return outcome !== "closed";
}

type Offer = { name: string; amount: number };
export type CancelResult =
  | { ok: true; roomId: string; cancelled: Offer; restored: Offer | null }
  | Extract<AuctionCancelReply, { ok: false }>;

/**
 * Cancel last offer, by the room master, while the current offer came from the chat (spec 005): the offer it
 * replaced is current again, or none, and the countdown restarts at AUCTION_MS from `now`.
 */
export function cancelOffer(callerId: string, now = Date.now()): Promise<CancelResult> {
  return db.transaction(async (tx) => {
    // From the database, holding the room's lock through the cancel, like the room master tools: a hand-over
    // waits for it, and a master who just handed over is refused.
    const roomId = await lockAsMaster(tx, callerId);
    if (!roomId) return { ok: false, error: "not_master" } as const;
    const [result, offer, name, prev] = (await redis.eval(
      CANCEL,
      3,
      auctionKey(roomId),
      AUCTION_ENDS_KEY,
      offersKey(roomId),
      roomId,
      now,
      AUCTION_MS,
    )) as string[];
    if (result !== "ok") return { ok: false, error: result as "no_auction" | "not_from_chat" } as const;
    const p = prev ? (JSON.parse(prev) as string[]) : null;
    return { ok: true, roomId, cancelled: { name, amount: Number(offer) }, restored: p && { name: p[2], amount: Number(p[0]) } } as const;
  });
}

/** Ends the room's auction and break without a sale, for a room that closed: nobody is left to sell to. */
export async function dropAuction(roomId: string): Promise<void> {
  await redis.multi().del(auctionKey(roomId), offersKey(roomId)).zrem(AUCTION_ENDS_KEY, roomId).zrem(TURN_STARTS_KEY, roomId).exec();
}

/** Rooms whose countdown ended by `now`. */
export function overdueAuctions(now = Date.now()): Promise<string[]> {
  return redis.zrangebyscore(AUCTION_ENDS_KEY, "-inf", now);
}

/** Rooms whose break ended by `now`. */
export function overdueBreaks(now = Date.now()): Promise<string[]> {
  return redis.zrangebyscore(TURN_STARTS_KEY, "-inf", now);
}

/** The running auction, else the last sale of the room's latest game, else none. `serverNow` is `now`. */
export async function auctionState(roomId: string, now = Date.now()): Promise<AuctionState> {
  const running = await redis.hgetall(auctionKey(roomId));
  if (running.id) return runningState(running, now, pendingSince(roomId));
  const [last] = await db
    .select({
      id: sales.id,
      item: { id: items.id, name: items.name, family: items.family, startingPrice: items.startingPrice },
      buyer: { userId: users.id, name: users.name },
      price: sales.price,
    })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .innerJoin(users, eq(users.id, sales.buyerId))
    // ORDER BY started_at DESC LIMIT 1 is the backward scan of games_room_started_idx.
    .where(sql`${sales.gameId} = (SELECT id FROM games WHERE room_id = ${roomId} ORDER BY started_at DESC LIMIT 1)`)
    .orderBy(desc(sales.soldAt))
    .limit(1);
  return last ? { status: "sold", ...last } : { status: "none" };
}
