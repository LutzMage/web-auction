import { randomInt, randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { items, roomMembers, rooms, roomWallets, sales, users } from "@/db/schema";
import type { AuctionBidReply, AuctionStartError, AuctionState } from "@/lib/events";
import { redis } from "@/lib/redis";

export const AUCTION_MS = 10_000;
// A room's running auction, as a hash of the fields below. In Redis like the grace deadlines: it outlives a
// dev server restart, and the sweep picks it up again.
export const auctionKey = (roomId: string) => `auction:${roomId}`;
// Room ids scored by when their countdown ends (ms since the epoch), so the sweep finds the overdue ones.
export const AUCTION_ENDS_KEY = "auction-ends";

// KEYS: the auction hash, auction-ends. ARGV: room id, end time, then the hash's field/value pairs.
// SET NX for a hash: a room that already has an auction gets nothing written, and the caller says "running".
const OPEN = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], unpack(ARGV, 3))
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
return 1`;

// KEYS: the auction hash, auction-ends. ARGV: now, room id.
// Marks an overdue auction closing and returns its fields. The end time is checked in the same script that
// marks it, so an offer (which refuses a closing auction) can't land between the check and the close.
// Claiming again is harmless: a repeat close finds the sale already recorded.
const CLAIM = `
local endsAt = redis.call('HGET', KEYS[1], 'endsAt')
if not endsAt then redis.call('ZREM', KEYS[2], ARGV[2]) return nil end
if tonumber(endsAt) > tonumber(ARGV[1]) then return nil end
redis.call('HSET', KEYS[1], 'closing', '1')
return redis.call('HGETALL', KEYS[1])`;

// KEYS: the auction hash, auction-ends. ARGV: room id, auction id.
// Only if the hash is still this auction: a slow close must never drop the next auction the room started since.
const DROP = `
local id = redis.call('HGET', KEYS[1], 'id')
if id and id ~= ARGV[2] then return 0 end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1`;

// KEYS: the auction hash, auction-ends. ARGV: room id, now, AUCTION_MS, amount, money, bidder id, bidder name,
// the auction id the caller read before the money.
// Checks and applies one offer, in the spec's order. Redis runs one script at a time, so two offers at the same
// moment apply in turn: the second sees the first and must beat it. Returns {'ok'} or {error, ...extras}.
const BID = `
local a = redis.call('HMGET', KEYS[1], 'id', 'endsAt', 'closing', 'bidderId', 'offer', 'startingPrice')
if not a[1] then return {'no_auction'} end
local now = tonumber(ARGV[2])
-- Another id: the auction this offer was for has closed and the next one started. Closing: the sweep claimed it.
if a[1] ~= ARGV[8] or a[3] or now >= tonumber(a[2]) then return {'ended'} end
if a[4] == ARGV[6] then return {'highest'} end
local minimum = a[5] and tonumber(a[5]) + 1 or tonumber(a[6])
if tonumber(ARGV[4]) < minimum then return {'too_low', tostring(minimum), a[5] or ''} end
if tonumber(ARGV[4]) > tonumber(ARGV[5]) then return {'too_much'} end
local endsAt = now + tonumber(ARGV[3])
redis.call('HSET', KEYS[1], 'offer', ARGV[4], 'bidderId', ARGV[6], 'bidderName', ARGV[7], 'endsAt', endsAt)
redis.call('ZADD', KEYS[2], endsAt, ARGV[1])
return {'ok'}`;

type StartResult = { ok: true; roomId: string } | { ok: false; error: AuctionStartError };
type BidResult = { ok: true; roomId: string } | Extract<AuctionBidReply, { ok: false }>;

function runningState(a: Record<string, string>, now: number): AuctionState {
  return {
    status: "running",
    id: a.id,
    item: { id: a.itemId, name: a.itemName, family: a.itemFamily, startingPrice: Number(a.startingPrice) },
    marked: { userId: a.markedId, name: a.markedName },
    offer: a.offer ? Number(a.offer) : null,
    bidder: a.bidderId ? { userId: a.bidderId, name: a.bidderName } : null,
    endsAt: Number(a.endsAt),
    serverNow: now,
  };
}

/**
 * Starts an auction in the caller's room: picks the item and the mark, with no offer yet and AUCTION_MS on
 * the clock from `now`. The marked player can pay the starting price, since they buy at it if nobody offers.
 */
export function startAuction(callerId: string, now = Date.now()): Promise<StartResult> {
  return db.transaction(async (tx): Promise<StartResult> => {
    // The caller's room, with the row lock that joins, leaves and the room master tools take: the seats can't
    // change before the auction is in Redis, and two starts run one after the other.
    const [room] = await tx
      .select({ id: rooms.id, masterId: rooms.masterId })
      .from(roomMembers)
      .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
      .where(and(eq(roomMembers.userId, callerId), isNull(roomMembers.leftAt)))
      .for("update", { of: rooms });
    if (room?.masterId !== callerId) return { ok: false, error: "not_master" };
    // Also while closing: the auction leaves Redis only once its sale is committed, so the next mark sees it.
    if (await redis.exists(auctionKey(room.id))) return { ok: false, error: "running" };

    const [last] = await tx
      .select({ markedId: sales.markedId })
      .from(sales)
      .where(eq(sales.roomId, room.id))
      .orderBy(desc(sales.soldAt))
      .limit(1);
    const seated = await tx
      .select({
        userId: roomMembers.userId,
        name: users.name,
        money: roomWallets.money,
        // Seated after the last marked player's place: their latest seat's joined_at, kept if they've left since.
        after: last
          ? sql<boolean>`${roomMembers.joinedAt} > (SELECT max(joined_at) FROM room_members WHERE room_id = ${room.id} AND user_id = ${last.markedId})`
          : sql<boolean>`false`,
      })
      .from(roomMembers)
      .innerJoin(users, eq(users.id, roomMembers.userId))
      .innerJoin(roomWallets, and(eq(roomWallets.roomId, roomMembers.roomId), eq(roomWallets.userId, roomMembers.userId)))
      .where(and(eq(roomMembers.roomId, room.id), isNull(roomMembers.leftAt)))
      .orderBy(asc(roomMembers.joinedAt));
    if (seated.length < 2) return { ok: false, error: "too_few_players" };

    const unsold = await tx
      .select({ id: items.id, name: items.name, family: items.family, startingPrice: items.startingPrice })
      .from(items)
      .where(notExists(tx.select({ id: sales.id }).from(sales).where(and(eq(sales.roomId, room.id), eq(sales.itemId, items.id)))));
    if (unsold.length === 0) return { ok: false, error: "no_items" };
    const richest = Math.max(...seated.map((m) => m.money));
    const affordable = unsold.filter((i) => i.startingPrice <= richest);
    if (affordable.length === 0) return { ok: false, error: "nobody_can_pay" };
    const item = affordable[randomInt(affordable.length)];

    // Someone can pay: the richest. The first auction marks any of them at random; later ones go in seat order
    // from the last marked player's place, wrapping around, skipping those who can't pay.
    const canPay = seated.filter((m) => m.money >= item.startingPrice);
    const marked = last ? [...canPay.filter((m) => m.after), ...canPay.filter((m) => !m.after)][0] : canPay[randomInt(canPay.length)];

    const auction = {
      id: randomUUID(),
      itemId: item.id,
      itemName: item.name,
      itemFamily: item.family,
      startingPrice: item.startingPrice,
      // offer, bidderId and bidderName stay absent until the first offer.
      markedId: marked.userId,
      markedName: marked.name,
      endsAt: now + AUCTION_MS,
    };
    // Still under the lock, so a leave that closes the room comes after and drops this auction.
    const opened = await redis.eval(OPEN, 2, auctionKey(room.id), AUCTION_ENDS_KEY, room.id, auction.endsAt, ...Object.entries(auction).flat());
    return opened === 1 ? { ok: true, roomId: room.id } : { ok: false, error: "running" };
  });
}

/**
 * An offer of `amount` (a positive whole number, already checked) by the player, in their room's auction, timed
 * at `now`. Accepted, it becomes the current offer and the countdown restarts at AUCTION_MS.
 */
export async function placeBid(userId: string, amount: number, now = Date.now()): Promise<BidResult> {
  const [seat] = await db
    .select({ roomId: roomMembers.roomId, name: users.name })
    .from(roomMembers)
    .innerJoin(users, eq(users.id, roomMembers.userId))
    .where(and(eq(roomMembers.userId, userId), isNull(roomMembers.leftAt)));
  if (!seat) return { ok: false, error: "no_seat" };

  // Which auction, then the money, in that order. Money only moves when a sale closes, and a sale ends the
  // auction it belongs to. So if the script still finds this auction running, no sale has happened since the
  // money was read. Reading the money first could pair the money from before the last sale with the next auction.
  const auctionId = await redis.hget(auctionKey(seat.roomId), "id");
  if (!auctionId) return { ok: false, error: "no_auction" };
  const [wallet] = await db
    .select({ money: roomWallets.money })
    .from(roomWallets)
    .where(and(eq(roomWallets.roomId, seat.roomId), eq(roomWallets.userId, userId)));

  const [result, ...extras] = (await redis.eval(
    BID,
    2,
    auctionKey(seat.roomId),
    AUCTION_ENDS_KEY,
    seat.roomId,
    now,
    AUCTION_MS,
    amount,
    wallet.money,
    userId,
    seat.name,
    auctionId,
  )) as string[];
  switch (result) {
    case "ok":
      return { ok: true, roomId: seat.roomId };
    case "too_low":
      return { ok: false, error: "too_low", minimum: Number(extras[0]), offer: extras[1] === "" ? null : Number(extras[1]) };
    case "too_much":
      return { ok: false, error: "too_much", money: wallet.money };
    default:
      return { ok: false, error: result as "no_auction" | "ended" | "highest" };
  }
}

/**
 * Closes the room's auction if its countdown ended by `now`: the highest offer buys the item. True when the
 * sale is recorded (by this call or an earlier one) and the auction has left Redis.
 */
export async function closeAuction(roomId: string, now = Date.now()): Promise<boolean> {
  const claimed = (await redis.eval(CLAIM, 2, auctionKey(roomId), AUCTION_ENDS_KEY, now, roomId)) as string[] | null;
  if (!claimed) return false;
  const a: Record<string, string> = {};
  for (let i = 0; i < claimed.length; i += 2) a[claimed[i]] = claimed[i + 1];
  // With no offer, the forced bid: the marked player buys at the starting price, even if they've left since.
  const buyerId = a.bidderId ?? a.markedId;
  const price = Number(a.offer ?? a.startingPrice);

  const sold = await db.transaction(async (tx) => {
    // The room's row lock orders the sale against a leave that closes the room: a closed room sells nothing.
    const [room] = await tx.select({ closedAt: rooms.closedAt }).from(rooms).where(eq(rooms.id, roomId)).for("update");
    if (room.closedAt) return false;
    // The auction's id is the key, so a repeat (a crash after the commit, two sweeps) inserts nothing.
    const [sale] = await tx
      .insert(sales)
      .values({ id: a.id, roomId, itemId: a.itemId, buyerId, markedId: a.markedId, price })
      .onConflictDoNothing()
      .returning({ id: sales.id });
    // In SQL, not read-then-write: the CHECK on money rejects an overdraft and rolls the sale back.
    if (sale) {
      await tx
        .update(roomWallets)
        .set({ money: sql`${roomWallets.money} - ${price}` })
        .where(and(eq(roomWallets.roomId, roomId), eq(roomWallets.userId, buyerId)));
    }
    return true;
  });
  // Only after the commit: a crash before this leaves the auction in Redis, and the next sweep closes it again.
  await redis.eval(DROP, 2, auctionKey(roomId), AUCTION_ENDS_KEY, roomId, a.id);
  return sold;
}

/** Ends the room's auction without a sale, for a room that closed: nobody is left to sell to. */
export async function dropAuction(roomId: string): Promise<void> {
  await redis.multi().del(auctionKey(roomId)).zrem(AUCTION_ENDS_KEY, roomId).exec();
}

/** Rooms whose countdown ended by `now`. */
export function overdueAuctions(now = Date.now()): Promise<string[]> {
  return redis.zrangebyscore(AUCTION_ENDS_KEY, "-inf", now);
}

/** The running auction, else the room's last sale, else none. `serverNow` is `now`. */
export async function auctionState(roomId: string, now = Date.now()): Promise<AuctionState> {
  const running = await redis.hgetall(auctionKey(roomId));
  if (running.id) return runningState(running, now);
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
    .where(eq(sales.roomId, roomId))
    .orderBy(desc(sales.soldAt))
    .limit(1);
  return last ? { status: "sold", ...last } : { status: "none" };
}
