import { randomInt, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, isNotNull, isNull, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { gamePlayers, games, items, roomMembers, rooms, sales, users } from "@/db/schema";
import type { GameNextError, GameResult, GameStartError, GameState } from "@/lib/events";
import { redis } from "@/lib/redis";
import { AUCTION_MS, auctionKey, openAuction, TURN_STARTS_KEY } from "./auction";
import type { Tx } from "./rooms";
import { CARDS_PER_PLAYER, rank, score } from "./scoring";

type Result<E> = { ok: true; roomId: string } | { ok: false; error: E };
/** started: the turn's auction runs. finished: no turn could start, so the game ended. none: nothing to do. */
export type TurnOutcome = "started" | "finished" | "none";

/**
 * The caller's room, with the row lock that joins, leaves, the room master tools and turn starts take. After a
 * wait, FOR UPDATE reads master_id as committed, so a master who has just handed over the role is refused.
 * Null unless the caller is seated there and is its master.
 */
export async function lockAsMaster(tx: Tx, callerId: string): Promise<string | null> {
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

/**
 * The game's active players, in seat order: in the game, holding a seat, not banned, with fewer than 4 cards, and
 * with at least the cheapest unsold card's starting price. The one definition of who can play: the mark, offers,
 * the member list and the end rule all use it.
 * `after`: seated after `lastMarkedId`'s place: their latest seat's joined_at, kept if they've left since.
 */
export function activePlayers(q: Pick<typeof db, "select">, gameId: string, lastMarkedId?: string) {
  return q
    .select({
      userId: gamePlayers.userId,
      name: users.name,
      money: gamePlayers.money,
      after: lastMarkedId
        ? sql<boolean>`${roomMembers.joinedAt} > (SELECT max(joined_at) FROM room_members WHERE room_id = ${games.roomId} AND user_id = ${lastMarkedId})`
        : sql<boolean>`false`,
    })
    .from(gamePlayers)
    .innerJoin(games, eq(games.id, gamePlayers.gameId))
    .innerJoin(
      roomMembers,
      and(eq(roomMembers.roomId, games.roomId), eq(roomMembers.userId, gamePlayers.userId), isNull(roomMembers.leftAt)),
    )
    .innerJoin(users, eq(users.id, gamePlayers.userId))
    .where(
      and(
        eq(gamePlayers.gameId, gameId),
        eq(gamePlayers.banned, false),
        sql`(SELECT count(*) FROM sales s WHERE s.game_id = ${gamePlayers.gameId} AND s.buyer_id = ${gamePlayers.userId}) < ${CARDS_PER_PLAYER}`,
        // No card left makes the minimum NULL, and nobody active.
        sql`${gamePlayers.money} >= (SELECT min(i.starting_price) FROM items i WHERE NOT EXISTS (SELECT 1 FROM sales s WHERE s.game_id = ${gamePlayers.gameId} AND s.item_id = i.id))`,
      ),
    )
    .orderBy(asc(roomMembers.joinedAt));
}

/** Every card sold in the game: who bought it, its family and its points. */
export function gameCards(q: Pick<typeof db, "select">, gameId: string) {
  return q
    .select({ buyerId: sales.buyerId, family: items.family, points: items.points })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .where(eq(sales.gameId, gameId));
}

/**
 * Ends the game with its results: every player not banned gets their points and place, and the game is finished.
 * The caller holds the room's row lock. Only a running game ends, so a second call writes nothing. True when this
 * call ended it.
 */
export async function endGame(tx: Tx, gameId: string): Promise<boolean> {
  // First, and guarded: a second end, even a concurrent one (it waits on this row), updates no row and stops here.
  const [ended] = await tx
    .update(games)
    .set({ status: "finished", endedAt: sql`now()` })
    .where(and(eq(games.id, gameId), eq(games.status, "running")))
    .returning({ id: games.id });
  if (!ended) return false;

  const players = await tx
    .select({ userId: gamePlayers.userId, money: gamePlayers.money })
    .from(gamePlayers)
    .where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.banned, false)));
  const cards = await gameCards(tx, gameId);
  const ranked = rank(players.map((p) => ({ ...p, points: score(cards.filter((c) => c.buyerId === p.userId)).points })));
  for (const p of ranked) {
    await tx
      .update(gamePlayers)
      .set({ points: p.points, place: p.place })
      .where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.userId, p.userId)));
  }
  return true;
}

/**
 * The end rule after a leave or a ban, with the room's row locked by `tx`: between turns, the game ends if fewer
 * than 2 players can still play. During an auction it waits, and the sale runs the rule right after. True when
 * this call ended the game: the caller drops its break after the commit.
 */
export async function endIfTooFewActive(tx: Tx, roomId: string): Promise<boolean> {
  const game = await runningGame(tx, roomId);
  if (!game) return false;
  // Auctions open under this lock, so none can start meanwhile.
  // shortcut: a sale that committed but hasn't left Redis yet still counts as an auction, so a leave in that instant
  // ends the game at the next turn start instead (Next card, or 30 s); close the window if it ever matters.
  if (await redis.exists(auctionKey(roomId))) return false;
  if ((await activePlayers(tx, game.id)).length >= 2) return false;
  return endGame(tx, game.id);
}

/** A room that closed abandons its running game: no winner, no results. The caller drops its auction and break. */
export function abandonGame(tx: Tx, roomId: string) {
  return tx
    .update(games)
    .set({ status: "abandoned", endedAt: sql`now()` })
    .where(and(eq(games.roomId, roomId), eq(games.status, "running")));
}

/** A ban takes the player out of the room's running game for good: never active again, and not ranked. */
export function banFromGame(tx: Tx, roomId: string, userId: string) {
  return tx
    .update(gamePlayers)
    .set({ banned: true })
    .where(
      and(
        eq(gamePlayers.userId, userId),
        sql`${gamePlayers.gameId} = (SELECT id FROM games WHERE room_id = ${roomId} AND status = 'running')`,
      ),
    );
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
 * and marks a player. With fewer than 2 active players, the game ends instead.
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
  const players = await activePlayers(tx, game.id, last?.markedId);
  if (players.length < 2) {
    await endGame(tx, game.id);
    return "finished";
  }
  const unsold = await tx
    .select({ id: items.id, name: items.name, family: items.family, startingPrice: items.startingPrice })
    .from(items)
    .where(notExists(tx.select({ id: sales.id }).from(sales).where(and(eq(sales.gameId, game.id), eq(sales.itemId, items.id)))));
  // Never empty: every active player can pay the cheapest unsold card.
  const richest = Math.max(...players.map((p) => p.money));
  const affordable = unsold.filter((i) => i.startingPrice <= richest);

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
      // A closed room's game was abandoned when it closed: a break that outlived it starts nothing.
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

/** The room's running game, else its last finished game, else none (also after an abandoned game). `serverNow` is `now`. */
export async function gameState(roomId: string, now = Date.now()): Promise<GameState> {
  // ORDER BY started_at DESC LIMIT 1 is the backward scan of games_room_started_idx.
  const [game] = await db
    .select({ id: games.id, status: games.status })
    .from(games)
    .where(eq(games.roomId, roomId))
    .orderBy(desc(games.startedAt))
    .limit(1);
  if (game?.status === "finished") return { status: "finished", id: game.id, results: await gameResults(game.id) };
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

/** The finished game's ranking, by place then name. Banned players have no place: they aren't ranked. */
async function gameResults(gameId: string): Promise<GameResult[]> {
  const [players, cards] = await Promise.all([
    db
      .select({ userId: gamePlayers.userId, name: users.name, place: gamePlayers.place, points: gamePlayers.points, money: gamePlayers.money })
      .from(gamePlayers)
      .innerJoin(users, eq(users.id, gamePlayers.userId))
      .where(and(eq(gamePlayers.gameId, gameId), isNotNull(gamePlayers.place)))
      .orderBy(asc(gamePlayers.place), asc(users.name)),
    gameCards(db, gameId),
  ]);
  return players.map((p) => ({
    userId: p.userId,
    name: p.name,
    place: p.place!,
    points: p.points!,
    money: p.money,
    families: score(cards.filter((c) => c.buyerId === p.userId)).families,
    decidedByMoney: players.some((o) => o.points === p.points && o.place !== p.place),
  }));
}
