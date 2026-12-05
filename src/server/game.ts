import { randomInt, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { gamePlayers, games, items, roomMembers, rooms, sales, users } from "@/db/schema";
import type { GameNextError, GameStartError, GameState } from "@/lib/events";
import { redis } from "@/lib/redis";
import { AUCTION_MS, auctionKey, openAuction, TURN_STARTS_KEY } from "./auction";
import type { Tx } from "./rooms";

type Result<E> = { ok: true; roomId: string } | { ok: false; error: E };
/** started: the turn's auction runs. finished: no turn could start, so the game ended. none: nothing to do. */
export type TurnOutcome = "started" | "finished" | "none";

/**
 * The caller's room, with the row lock that joins, leaves, the room master tools and turn starts take. After a
 * wait, FOR UPDATE reads master_id as committed, so a master who has just handed over the role is refused.
 * Null unless the caller is seated there and is its master.
 */
async function lockAsMaster(tx: Tx, callerId: string): Promise<string | null> {
  const [room] = await tx
    .select({ id: rooms.id, masterId: rooms.masterId })
    .from(roomMembers)
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .where(and(eq(roomMembers.userId, callerId), isNull(roomMembers.leftAt)))
    .for("update", { of: rooms });
  return room?.masterId === callerId ? room.id : null;
}

function runningGame(q: Pick<typeof db, "select">, roomId: string) {
  return q
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.roomId, roomId), eq(games.status, "running")))
    .then(([game]) => game ?? null);
}

/** Starts a game in the caller's room: every seated player joins with $800, and turn 1 starts at once. */
export function startGame(callerId: string, now = Date.now()): Promise<Result<GameStartError>> {
  return db.transaction(async (tx): Promise<Result<GameStartError>> => {
    const roomId = await lockAsMaster(tx, callerId);
    if (!roomId) return { ok: false, error: "not_master" };
    if (await runningGame(tx, roomId)) return { ok: false, error: "running" };
    const seated = await tx
      .select({ userId: roomMembers.userId })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, roomId), isNull(roomMembers.leftAt)));
    if (seated.length < 2) return { ok: false, error: "too_few_players" };

    const [game] = await tx.insert(games).values({ roomId, status: "running" }).returning({ id: games.id });
    // $800 each is the column's default.
    await tx.insert(gamePlayers).values(seated.map((s) => ({ gameId: game.id, userId: s.userId })));
    // In the same transaction, and the auction is its last write: a failure anywhere rolls the whole game back.
    await startTurnIn(tx, roomId, now);
    return { ok: true, roomId };
  });
}

/**
 * Starts the next turn of the room's running game, with the room's row already locked by `tx`: picks a card
 * and marks a player. When no turn can start, the game ends.
 */
async function startTurnIn(tx: Tx, roomId: string, now: number): Promise<TurnOutcome> {
  const game = await runningGame(tx, roomId);
  if (!game) return "none";
  if (await redis.exists(auctionKey(roomId))) return "none"; // a turn is already on

  const [last] = await tx
    .select({ markedId: sales.markedId })
    .from(sales)
    .where(eq(sales.gameId, game.id))
    .orderBy(desc(sales.soldAt))
    .limit(1);
  // The game's players who hold a seat, in seat order. A player who joined during the game has no row: they watch.
  const players = await tx
    .select({
      userId: gamePlayers.userId,
      name: users.name,
      money: gamePlayers.money,
      // Seated after the last marked player's place: their latest seat's joined_at, kept if they've left since.
      after: last
        ? sql<boolean>`${roomMembers.joinedAt} > (SELECT max(joined_at) FROM room_members WHERE room_id = ${roomId} AND user_id = ${last.markedId})`
        : sql<boolean>`false`,
    })
    .from(gamePlayers)
    .innerJoin(
      roomMembers,
      and(eq(roomMembers.roomId, roomId), eq(roomMembers.userId, gamePlayers.userId), isNull(roomMembers.leftAt)),
    )
    .innerJoin(users, eq(users.id, gamePlayers.userId))
    .where(and(eq(gamePlayers.gameId, game.id), eq(gamePlayers.banned, false)))
    .orderBy(asc(roomMembers.joinedAt));
  const unsold = await tx
    .select({ id: items.id, name: items.name, family: items.family, startingPrice: items.startingPrice })
    .from(items)
    .where(notExists(tx.select({ id: sales.id }).from(sales).where(and(eq(sales.gameId, game.id), eq(sales.itemId, items.id)))));
  const richest = Math.max(0, ...players.map((p) => p.money));
  const affordable = unsold.filter((i) => i.startingPrice <= richest);

  // shortcut: ends the game, without results, whenever no turn can start; scoring and the end rule replace this.
  if (players.length < 2 || affordable.length === 0) {
    await tx.update(games).set({ status: "finished", endedAt: sql`now()` }).where(eq(games.id, game.id));
    return "finished";
  }

  const item = affordable[randomInt(affordable.length)];
  // Someone can pay: the richest. The first turn marks any of them at random; later ones go in seat order
  // from the last marked player's place, wrapping around, skipping those who can't pay.
  const canPay = players.filter((p) => p.money >= item.startingPrice);
  const marked = last ? [...canPay.filter((p) => p.after), ...canPay.filter((p) => !p.after)][0] : canPay[randomInt(canPay.length)];
  const [{ sold }] = await tx.select({ sold: count() }).from(sales).where(eq(sales.gameId, game.id));

  // Still under the lock, so a leave that closes the room comes after and drops this auction.
  const opened = await openAuction(roomId, {
    id: randomUUID(),
    gameId: game.id,
    turn: sold + 1,
    itemId: item.id,
    itemName: item.name,
    itemFamily: item.family,
    startingPrice: item.startingPrice,
    markedId: marked.userId,
    markedName: marked.name,
    endsAt: now + AUCTION_MS,
  });
  return opened ? "started" : "none";
}

/**
 * Ends the room's break and starts its next turn, if the break is still there to claim. Only the caller whose
 * ZREM removed it goes on, so the sweep and Next card never both start a turn. Null when it was already claimed.
 */
export async function startTurnAfterBreak(roomId: string, now = Date.now()): Promise<TurnOutcome | null> {
  if ((await redis.zrem(TURN_STARTS_KEY, roomId)) !== 1) return null;
  try {
    return await db.transaction(async (tx) => {
      const [room] = await tx.select({ closedAt: rooms.closedAt }).from(rooms).where(eq(rooms.id, roomId)).for("update");
      // shortcut: a closed room's game stays running, with nothing more to do; leaving a game will abandon it.
      if (!room || room.closedAt) return "none";
      return startTurnIn(tx, roomId, now);
    });
  } catch (err) {
    await redis.zadd(TURN_STARTS_KEY, now, roomId); // give the break back, so the next sweep tries again
    throw err;
  }
}

/** Next card: the room master ends the break now. */
export function nextTurn(callerId: string, now = Date.now()): Promise<Result<GameNextError>> {
  return db.transaction(async (tx): Promise<Result<GameNextError>> => {
    const roomId = await lockAsMaster(tx, callerId);
    if (!roomId) return { ok: false, error: "not_master" };
    // The same claim as the sweep's: a second press, or the sweep, finds the break gone.
    if ((await redis.zrem(TURN_STARTS_KEY, roomId)) !== 1) return { ok: false, error: "no_break" };
    try {
      await startTurnIn(tx, roomId, now);
    } catch (err) {
      await redis.zadd(TURN_STARTS_KEY, now, roomId);
      throw err;
    }
    return { ok: true, roomId };
  });
}

/**
 * On server start, gives every running game with neither an auction nor a break a break that ends at `now`.
 * A crash between a sale's commit and its break, or inside a turn start, would otherwise leave it with nothing to do.
 */
export async function seedBreaks(now = Date.now()): Promise<void> {
  for (const { roomId } of await db.select({ roomId: games.roomId }).from(games).where(eq(games.status, "running"))) {
    // NX: a break that survived the restart keeps its end.
    if (!(await redis.exists(auctionKey(roomId)))) await redis.zadd(TURN_STARTS_KEY, "NX", now, roomId);
  }
}

/** The room's running game, else its last finished game, else none. `serverNow` is `now`. */
export async function gameState(roomId: string, now = Date.now()): Promise<GameState> {
  // ORDER BY started_at DESC LIMIT 1 is the backward scan of games_room_started_idx.
  const [game] = await db
    .select({ id: games.id, status: games.status })
    .from(games)
    .where(eq(games.roomId, roomId))
    .orderBy(desc(games.startedAt))
    .limit(1);
  if (game?.status === "finished") return { status: "finished", id: game.id, results: [] };
  if (game?.status !== "running") return { status: "none" };

  const [[counts], turn, breakEnd] = await Promise.all([
    db.execute<{ total: number; sold: number }>(
      sql`SELECT (SELECT count(*)::int FROM items) AS total, (SELECT count(*)::int FROM sales WHERE game_id = ${game.id}) AS sold`,
    ),
    redis.hget(auctionKey(roomId), "turn"),
    redis.zscore(TURN_STARTS_KEY, roomId),
  ]);
  return {
    status: "running",
    id: game.id,
    // During a break, the turn that just ended: its card is among the sold ones.
    turn: turn === null ? counts.sold : Number(turn),
    cardsLeft: counts.total - counts.sold,
    breakEndsAt: turn === null && breakEnd !== null ? Number(breakEnd) : null,
    serverNow: now,
  };
}
