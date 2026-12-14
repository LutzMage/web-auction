import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { gamePlayers, games, items, rooms, sales, users } from "@/db/schema";
import { redis } from "@/lib/redis";
import {
  AUCTION_ENDS_KEY,
  AUCTION_MS,
  auctionKey,
  auctionState,
  BREAK_MS,
  cancelOffer,
  closeAuction,
  dropAuction,
  offersKey,
  placeBid,
  TURN_STARTS_KEY,
} from "./auction";
import { nextTurn, startGame } from "./game";
import { arrive, pendingSince } from "./offer-queue";
import { banMember, muteMember } from "./moderation";
import { createRoom, joinRoom, leaveRoom, seatedMembers } from "./rooms";

// Every test signs up its own players and rooms. Items are the 34 seeded by migration 0005, shared by all games.
async function newPlayers(count: number) {
  const rows = await db
    .insert(users)
    .values(Array.from({ length: count }, (_, i) => ({ name: `player ${i + 1}` })))
    .returning({ id: users.id });
  return rows.map((r) => r.id);
}

/** A room with `seated` players in seat order, the room master first, and a game started at `now`: turn 1 runs. */
async function newGame(seated = 2, now = Date.now()) {
  const players = await newPlayers(seated);
  const created = await createRoom(players[0]);
  if (!created.ok) throw new Error("setup: createRoom failed");
  for (const id of players.slice(1)) await joinRoom(id, created.code);
  const roomId = created.roomId;
  expect(await startGame(players[0], now)).toEqual({ ok: true, roomId });
  const [game] = await db.select({ id: games.id }).from(games).where(and(eq(games.roomId, roomId), eq(games.status, "running")));
  return { roomId, code: created.code, gameId: game.id, master: players[0], players, now };
}

const setMoney = (gameId: string, userIds: string[], money: number) =>
  db
    .update(gamePlayers)
    .set({ money })
    .where(and(eq(gamePlayers.gameId, gameId), sql`${gamePlayers.userId} IN ${userIds}`));
const moneyOf = (gameId: string, userId: string) =>
  db
    .select({ money: gamePlayers.money })
    .from(gamePlayers)
    .where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.userId, userId)))
    .then(([p]) => p.money);

/** Records sales of these items in the game, as if earlier turns had sold them. */
const sell = (gameId: string, roomId: string, buyerId: string, itemIds: string[]) =>
  db.insert(sales).values(itemIds.map((itemId) => ({ id: randomUUID(), gameId, roomId, itemId, buyerId, markedId: buyerId, price: 1 })));

const unsoldIn = (gameId: string) =>
  db
    .select()
    .from(items)
    .where(sql`${items.id} NOT IN (SELECT item_id FROM sales WHERE game_id = ${gameId})`)
    .orderBy(asc(items.startingPrice), asc(items.id));
const salesIn = (gameId: string) => db.select().from(sales).where(eq(sales.gameId, gameId));
const moneyAndCards = async (roomId: string) => (await seatedMembers(roomId)).map((m) => [m.userId, m.money, m.families]);

async function running(roomId: string, now = Date.now()) {
  const state = await auctionState(roomId, now);
  if (state.status !== "running") throw new Error(`expected a running auction, got ${state.status}`);
  return state;
}

/** Lets the running turn's countdown run out and closes it at its end time. Returns who was marked, and when. */
async function finishTurn(roomId: string) {
  const { marked, endsAt } = await running(roomId);
  expect(await closeAuction(roomId, endsAt)).toBe(true);
  return { marked: marked.userId, t: endsAt };
}

/** Ends the break with Next card and returns who the new turn marks. */
async function next(master: string, roomId: string, t: number) {
  expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
  return (await running(roomId)).marked.userId;
}

/** The player seated after `userId`, wrapping from the last seat to the first. */
const after = (players: string[], userId: string) => players[(players.indexOf(userId) + 1) % players.length];

describe("a turn", () => {
  test("has a card, a marked player, no offer yet, and 10 seconds on the clock", async () => {
    const now = Date.now();
    const { roomId, players } = await newGame(2, now);

    const state = await running(roomId, now);
    const [item] = await db.select().from(items).where(eq(items.id, state.item.id));
    expect(state).toEqual({
      status: "running",
      id: expect.any(String),
      item: { id: item.id, name: item.name, family: item.family, startingPrice: item.startingPrice },
      marked: { userId: expect.any(String), name: expect.stringMatching(/^player [12]$/) },
      offer: null,
      bidder: null,
      offerFrom: null,
      reading: false,
      endsAt: now + AUCTION_MS,
      serverNow: now,
    });
    expect(players).toContain(state.marked.userId);
    // The closer finds it by its end time.
    expect(Number(await redis.zscore(AUCTION_ENDS_KEY, roomId))).toBe(now + AUCTION_MS);
  });

  test("picks only a card unsold in the game that a seated player can pay", async () => {
    const { roomId, gameId, master, players } = await newGame(2);
    const [outsider] = await newPlayers(1); // buys the other cards, so the players stay under 4 cards
    const { t } = await finishTurn(roomId);
    const unsold = await unsoldIn(gameId);
    const cheap = unsold[0];
    const dear = unsold.at(-1)!;
    expect(dear.startingPrice).toBeGreaterThan(cheap.startingPrice);
    // Two cards left: the cheapest and the dearest. Nobody can pay the dearest.
    await sell(gameId, roomId, outsider, unsold.filter((i) => i !== cheap && i !== dear).map((i) => i.id));
    await setMoney(gameId, players, dear.startingPrice - 1);

    await next(master, roomId, t);
    expect((await running(roomId)).item.id).toBe(cheap.id);
  });
});

describe("the mark", () => {
  test("the first turn marks a random seated player", async () => {
    const seats = new Set<number>();
    // 2 players per game, 20 games: both seats get the first mark unless the draw is broken (odds 2^-19).
    for (let i = 0; i < 20; i++) {
      const { roomId, players } = await newGame(2);
      seats.add(players.indexOf((await running(roomId)).marked.userId));
    }
    expect(seats).toEqual(new Set([0, 1]));
  });

  test("then the mark moves in seat order and wraps around", async () => {
    const { roomId, master, players } = await newGame(3);
    const marks = [];
    for (let i = 0; i < 4; i++) {
      const { marked, t } = await finishTurn(roomId);
      marks.push(marked);
      if (i < 3) await next(master, roomId, t);
    }
    for (let i = 1; i < 4; i++) expect(marks[i]).toBe(after(players, marks[i - 1]));
  });

  test("a player who can't pay is skipped", async () => {
    const { roomId, gameId, master, players } = await newGame(3);
    const { marked: first, t } = await finishTurn(roomId);
    const broke = after(players, first);
    await setMoney(gameId, [broke], 0);
    expect(await next(master, roomId, t)).toBe(after(players, broke));
  });

  test("follows the last sale's marked player, not its buyer", async () => {
    const { roomId, gameId, master, players } = await newGame(3);
    const { t } = await finishTurn(roomId);
    const [item] = await unsoldIn(gameId);
    // A later sale where the third seat outbid the marked first seat: after the buyer would wrap to the first seat.
    await db.insert(sales).values({ id: randomUUID(), gameId, roomId, itemId: item.id, buyerId: players[2], markedId: players[0], price: item.startingPrice });
    expect(await next(master, roomId, t)).toBe(players[1]);
  });

  test("a marked player who left keeps their place: the next seat after it is marked", async () => {
    const { roomId, gameId, master, players } = await newGame(4);
    const [, second, third, fourth] = players;
    const turn1 = await finishTurn(roomId);
    // A later sale that marked the second seat, so turn 2 marks the third.
    const [item] = await unsoldIn(gameId);
    await db.insert(sales).values({ id: randomUUID(), gameId, roomId, itemId: item.id, buyerId: second, markedId: second, price: item.startingPrice });
    expect(await next(master, roomId, turn1.t)).toBe(third);
    const turn2 = await finishTurn(roomId);

    await leaveRoom(third);
    expect(await next(master, roomId, turn2.t)).toBe(fourth);
  });
});

describe("closeAuction", () => {
  test("with no offer, the marked player buys at the starting price, once, and the break begins", async () => {
    const { roomId, gameId, players } = await newGame(2);
    const { id, item, marked, endsAt } = await running(roomId);
    const other = players.find((p) => p !== marked.userId)!;

    expect(await closeAuction(roomId, endsAt)).toBe(true);
    expect(await salesIn(gameId)).toEqual([
      expect.objectContaining({ id, gameId, roomId, itemId: item.id, buyerId: marked.userId, markedId: marked.userId, price: item.startingPrice }),
    ]);
    expect(await moneyAndCards(roomId)).toEqual(
      players.map((p) => (p === other ? [p, 800, []] : [p, 800 - item.startingPrice, [{ family: item.family, count: 1, bonus: 0 }]])),
    );
    // The auction left Redis after the commit, in the same step that started the break.
    expect(await redis.exists(auctionKey(roomId))).toBe(0);
    expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).toBeNull();
    expect(Number(await redis.zscore(TURN_STARTS_KEY, roomId))).toBe(endsAt + BREAK_MS);
    expect(await auctionState(roomId)).toEqual({ status: "sold", id, item, buyer: marked, price: item.startingPrice });
  });

  test("the forced bid binds a marked player who has left", async () => {
    const { roomId, gameId } = await newGame(3);
    const { id, item, marked, endsAt } = await running(roomId);
    await leaveRoom(marked.userId);

    expect(await closeAuction(roomId, endsAt)).toBe(true);
    expect(await salesIn(gameId)).toEqual([expect.objectContaining({ id, buyerId: marked.userId, price: item.startingPrice })]);
    expect(await moneyOf(gameId, marked.userId)).toBe(800 - item.startingPrice);
  });

  test("nothing closes before the countdown ends", async () => {
    const { roomId, gameId } = await newGame(2);
    const { endsAt } = await running(roomId);
    expect(await closeAuction(roomId, endsAt - 1)).toBe(false);
    expect(await salesIn(gameId)).toEqual([]);
    expect((await running(roomId)).endsAt).toBe(endsAt);
    expect(await redis.zscore(TURN_STARTS_KEY, roomId)).toBeNull();
  });

  test("two closes at the same moment record one sale", async () => {
    const { roomId, gameId } = await newGame(2);
    const { item, endsAt } = await running(roomId);

    await Promise.all([closeAuction(roomId, endsAt), closeAuction(roomId, endsAt)]);
    expect(await salesIn(gameId)).toHaveLength(1);
    expect((await seatedMembers(roomId)).map((m) => m.money).sort((a, b) => a! - b!)).toEqual([800 - item.startingPrice, 800]);
  });

  test("closing again after a crash between the commit and Redis changes nothing", async () => {
    const { roomId, gameId } = await newGame(2);
    const { endsAt } = await running(roomId);
    const saved = await redis.hgetall(auctionKey(roomId));
    expect(await closeAuction(roomId, endsAt)).toBe(true);
    const money = await moneyAndCards(roomId);

    // The process died after the sale committed and before the auction left Redis.
    await redis.hset(auctionKey(roomId), saved);
    await redis.zadd(AUCTION_ENDS_KEY, endsAt, roomId);
    await redis.zrem(TURN_STARTS_KEY, roomId);
    expect(await closeAuction(roomId, endsAt + 5_000)).toBe(true);
    expect(await salesIn(gameId)).toHaveLength(1);
    expect(await moneyAndCards(roomId)).toEqual(money);
    expect(await redis.exists(auctionKey(roomId))).toBe(0);
    expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).toBeNull();
    expect(Number(await redis.zscore(TURN_STARTS_KEY, roomId))).toBe(endsAt + 5_000 + BREAK_MS); // and the break is back
  });

  test("an auction whose room closes leaves Redis without a sale or a break", async () => {
    const { roomId, gameId, players } = await newGame(2);
    const { endsAt } = await running(roomId);
    for (const p of players) await leaveRoom(p);

    expect(await redis.exists(auctionKey(roomId))).toBe(0);
    expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).toBeNull();
    expect(await closeAuction(roomId, endsAt)).toBe(false);
    expect(await salesIn(gameId)).toEqual([]);
    expect(await redis.zscore(TURN_STARTS_KEY, roomId)).toBeNull();
    for (const p of players) expect(await moneyOf(gameId, p)).toBe(800);
  });
});

describe("placeBid", () => {
  /** A game of 3 in turn 1, and a bidder who is neither the room master nor marked. */
  async function biddingGame() {
    const game = await newGame(3);
    const auction = await running(game.roomId, game.now);
    const marked = auction.marked.userId;
    const bidder = game.players.find((p) => p !== marked && p !== game.master)!;
    const other = game.players.find((p) => p !== marked && p !== bidder)!; // the master, unless the master is marked
    return { ...game, auction, sp: auction.item.startingPrice, marked, bidder, other };
  }

  /** Holds the room's row lock until the returned function is called, so a sale waits mid-close. */
  async function holdRoomLock(roomId: string) {
    let release!: () => void;
    const holding = new Promise<void>((resolve) => (release = resolve));
    let done!: Promise<unknown>;
    await new Promise<void>((locked) => {
      done = db.transaction(async (tx) => {
        await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, roomId)).for("update");
        locked();
        await holding;
      });
    });
    return () => {
      release();
      return done;
    };
  }

  test("no_seat without a seat; not_playing with no game, or for a player who joined during it; no_auction in a break", async () => {
    const [stranger, late] = await newPlayers(2);
    expect(await placeBid(stranger, 100)).toEqual({ ok: false, error: "no_seat" });

    const { roomId, code, master, now } = await newGame(2);
    await joinRoom(late, code);
    expect(await placeBid(late, 100, now)).toEqual({ ok: false, error: "not_playing" });
    await finishTurn(roomId);
    expect(await placeBid(master, 100)).toEqual({ ok: false, error: "no_auction" });

    const players = await newPlayers(2);
    const created = await createRoom(players[0]);
    await joinRoom(players[1], created.ok ? created.code : "");
    expect(await placeBid(players[1], 100)).toEqual({ ok: false, error: "not_playing" });
  });

  test("the first offer at exactly the starting price is accepted and restarts the countdown; one below is too_low", async () => {
    const { roomId, now, sp, bidder } = await biddingGame();
    expect(await placeBid(bidder, sp - 1, now + 1_000)).toEqual({ ok: false, error: "too_low", offer: null, minimum: sp });

    expect(await placeBid(bidder, sp, now + 3_000)).toEqual({ ok: true, roomId });
    const state = await running(roomId);
    expect(state).toMatchObject({ offer: sp, bidder: { userId: bidder, name: expect.any(String) }, endsAt: now + 3_000 + AUCTION_MS });
    expect(Number(await redis.zscore(AUCTION_ENDS_KEY, roomId))).toBe(now + 3_000 + AUCTION_MS);
    // The old end has passed, but the offer moved it: nothing closes.
    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(false);
  });

  test("after the first offer, a raise must beat it by at least $1", async () => {
    const { roomId, now, sp, bidder, other } = await biddingGame();
    await placeBid(bidder, sp, now);
    expect(await placeBid(other, sp, now + 1)).toEqual({ ok: false, error: "too_low", offer: sp, minimum: sp + 1 });
    expect(await placeBid(other, sp + 1, now + 2)).toEqual({ ok: true, roomId });
    expect(await running(roomId)).toMatchObject({ offer: sp + 1, bidder: { userId: other } });
  });

  test("too_much above the bidder's money in the game, with their money", async () => {
    const { roomId, gameId, now, sp, bidder } = await biddingGame();
    await setMoney(gameId, [bidder], sp + 5);
    expect(await placeBid(bidder, sp + 6, now)).toEqual({ ok: false, error: "too_much", money: sp + 5 });
    expect(await placeBid(bidder, sp + 5, now)).toEqual({ ok: true, roomId });
  });

  test("refusals come in the spec's order: ended before highest, highest before too_low, too_low before too_much", async () => {
    const { roomId, gameId, now, sp, marked, bidder, other } = await biddingGame();
    await placeBid(bidder, sp, now);
    const endsAt = now + AUCTION_MS;
    expect(await placeBid(bidder, sp + 10, endsAt)).toEqual({ ok: false, error: "ended" }); // also the highest
    expect(await placeBid(bidder, sp - 1, now + 1)).toEqual({ ok: false, error: "highest" }); // also too low
    expect(await placeBid(marked, sp + 100, now + 1)).toEqual({ ok: true, roomId });
    // Still able to pay the cheapest card, so still playing, but not an offer of sp + 50.
    await setMoney(gameId, [other], (await unsoldIn(gameId))[0].startingPrice);
    expect(await placeBid(other, sp + 50, now + 2)).toMatchObject({ ok: false, error: "too_low" }); // also too much
  });

  test("an offer at exactly the end time is ended, by the clock passed in; a millisecond before is accepted", async () => {
    const { roomId, now, sp, bidder, other } = await biddingGame();
    expect(await placeBid(bidder, sp, now + AUCTION_MS)).toEqual({ ok: false, error: "ended" });
    expect(await placeBid(other, sp, now + AUCTION_MS - 1)).toEqual({ ok: true, roomId });
  });

  test("two offers at the same moment: exactly one is accepted", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, now, sp, bidder, other } = await biddingGame();
      const results = await Promise.all([placeBid(bidder, sp, now + 1), placeBid(other, sp, now + 1)]);
      expect(results).toEqual(
        expect.arrayContaining([{ ok: true, roomId }, { ok: false, error: "too_low", offer: sp, minimum: sp + 1 }]),
      );
      const winner = results[0].ok ? bidder : other;
      expect(await running(roomId)).toMatchObject({ offer: sp, bidder: { userId: winner } });
    }
  });

  test("the marked player can offer first, raise again after being outbid, and buys at their last offer", async () => {
    const { roomId, gameId, now, sp, marked, bidder } = await biddingGame();
    expect(await placeBid(marked, sp, now)).toEqual({ ok: true, roomId });
    expect(await placeBid(bidder, sp + 1, now + 1)).toEqual({ ok: true, roomId });
    expect(await placeBid(marked, sp + 2, now + 2)).toEqual({ ok: true, roomId });

    expect(await closeAuction(roomId, now + 2 + AUCTION_MS)).toBe(true);
    expect(await salesIn(gameId)).toEqual([expect.objectContaining({ buyerId: marked, markedId: marked, price: sp + 2 })]);
    expect(await moneyOf(gameId, marked)).toBe(800 - sp - 2);
    expect(await moneyOf(gameId, bidder)).toBe(800);
  });

  test("a lone offer from a player who isn't marked buys the card, and the marked player pays nothing", async () => {
    const { roomId, gameId, now, sp, marked, bidder } = await biddingGame();
    await placeBid(bidder, sp, now);
    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
    expect(await salesIn(gameId)).toEqual([expect.objectContaining({ buyerId: bidder, markedId: marked, price: sp })]);
    expect(await moneyOf(gameId, bidder)).toBe(800 - sp);
    expect(await moneyOf(gameId, marked)).toBe(800);
  });

  test("offers are binding: a bidder who leaves, or is banned, still buys", async () => {
    for (const gone of ["left", "banned"] as const) {
      const { roomId, gameId, master, now, sp, bidder } = await biddingGame();
      await placeBid(bidder, sp + 3, now);
      if (gone === "left") await leaveRoom(bidder);
      else expect(await banMember(master, bidder)).toMatchObject({ ok: true });

      expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
      expect(await salesIn(gameId)).toEqual([expect.objectContaining({ buyerId: bidder, price: sp + 3 })]);
      expect(await moneyOf(gameId, bidder)).toBe(800 - sp - 3);
    }
  });

  test("a muted player can bid", async () => {
    const { roomId, master, now, sp, bidder } = await biddingGame();
    expect(await muteMember(master, bidder)).toMatchObject({ ok: true });
    expect(await placeBid(bidder, sp, now)).toEqual({ ok: true, roomId });
  });

  test("an offer racing the closer: once the sweep has claimed the auction, it's ended even before the end time", async () => {
    const { roomId, gameId, now, sp, marked, bidder } = await biddingGame();
    const endsAt = now + AUCTION_MS;
    // The sale waits on the room lock after the claim, as if the offer reached Redis in between.
    const release = await holdRoomLock(roomId);
    const closing = closeAuction(roomId, endsAt);
    await vi.waitFor(async () => expect(await redis.hget(auctionKey(roomId), "closing")).toBe("1"));
    // Its clock read was before the end: only the claim tells it the auction is over.
    expect(await placeBid(bidder, sp, endsAt - 1)).toEqual({ ok: false, error: "ended" });
    await release();

    expect(await closing).toBe(true);
    expect(await salesIn(gameId)).toEqual([expect.objectContaining({ buyerId: marked, price: sp })]);
  });

  test("an offer meant for an auction that closed meanwhile is ended, never applied to the next one", async () => {
    const { roomId, master, now, sp, bidder } = await biddingGame();
    const hget = redis.hget.bind(redis);
    // placeBid reads which auction it bids on, then the money. Between the two, this turn closes and the next starts.
    vi.spyOn(redis, "hget").mockImplementationOnce(async (...args: Parameters<typeof redis.hget>) => {
      const id = await hget(...args);
      await closeAuction(roomId, now + AUCTION_MS);
      await nextTurn(master, now + AUCTION_MS + 1);
      return id;
    });
    expect(await placeBid(bidder, sp, now + AUCTION_MS + 2)).toEqual({ ok: false, error: "ended" });
    expect(await running(roomId)).toMatchObject({ offer: null, bidder: null });
    vi.restoreAllMocks();
  });
});

describe("offers read from the chat (spec 005)", () => {
  async function chatGame() {
    const game = await newGame(3);
    const auction = await running(game.roomId, game.now);
    const [bidder, other] = game.players.filter((p) => p !== auction.marked.userId);
    return { ...game, sp: auction.item.startingPrice, endsAt: auction.endsAt, bidder, other };
  }

  test("an offer is on time by its arrival, and the countdown restarts from when it's accepted", async () => {
    const { roomId, sp, endsAt, bidder, other } = await chatGame();
    expect(await running(roomId)).toMatchObject({ offer: null, offerFrom: null, reading: false });
    // Read while the countdown ran out: it arrived a millisecond before the end.
    expect(await placeBid(bidder, sp, endsAt + 2_000, endsAt - 1, "chat")).toEqual({ ok: true, roomId });
    expect(await running(roomId, endsAt + 2_000)).toMatchObject({ offer: sp, offerFrom: "chat", endsAt: endsAt + 2_000 + AUCTION_MS });
    // Arrived at the (new) end: too late, however early it's applied.
    const newEnd = endsAt + 2_000 + AUCTION_MS;
    expect(await placeBid(other, sp + 1, newEnd - 5_000, newEnd, "chat")).toEqual({ ok: false, error: "ended" });
  });

  test("a bid box offer is marked bid_box, by default", async () => {
    const { roomId, now, sp, bidder, other } = await chatGame();
    await placeBid(bidder, sp, now + 1, now + 1, "chat");
    expect(await placeBid(other, sp + 1, now + 2)).toEqual({ ok: true, roomId });
    expect(await running(roomId, now + 2)).toMatchObject({ offer: sp + 1, offerFrom: "bid_box" });
  });

  test("the sale waits while an arrival before the end is pending, and reports reading meanwhile", async () => {
    const { roomId, gameId, endsAt } = await chatGame();
    const ticket = arrive(roomId, endsAt - 1);
    expect(await running(roomId, endsAt - 1)).toMatchObject({ reading: false }); // the countdown hasn't ended
    expect(await running(roomId, endsAt)).toMatchObject({ reading: true });
    expect(await closeAuction(roomId, endsAt, pendingSince(roomId))).toBe("held");
    expect(await salesIn(gameId)).toEqual([]);

    ticket.drop();
    expect(await running(roomId, endsAt)).toMatchObject({ reading: false });
    expect(await closeAuction(roomId, endsAt, pendingSince(roomId))).toBe(true);
    expect(await salesIn(gameId)).toHaveLength(1);
  });

  test("an arrival at or after the end holds nothing: it's too late anyway", async () => {
    const { roomId, gameId, endsAt } = await chatGame();
    expect(await closeAuction(roomId, endsAt, endsAt)).toBe(true);
    expect(await salesIn(gameId)).toHaveLength(1);
  });
});

describe("cancelOffer (spec 005)", () => {
  /** A game of 3 in turn 1: the room master, and two players who are neither the master nor marked when possible. */
  async function cancelGame() {
    const game = await newGame(3);
    const auction = await running(game.roomId, game.now);
    const [ana, bruno] = game.players.filter((p) => p !== game.master);
    const nameOf = async (id: string) => (await db.select({ name: users.name }).from(users).where(eq(users.id, id)))[0].name;
    return { ...game, sp: auction.item.startingPrice, endsAt: auction.endsAt, ana, bruno, anaName: await nameOf(ana), brunoName: await nameOf(bruno) };
  }
  const chat = (userId: string, amount: number, now: number) => placeBid(userId, amount, now, now, "chat");
  const offersLeft = (roomId: string) => redis.llen(offersKey(roomId));

  test("refusals, in order: not the room master, then no auction, then an offer that didn't come from the chat", async () => {
    const [stranger] = await newPlayers(1);
    const { roomId, master, now, sp, ana, bruno } = await cancelGame();
    expect(await cancelOffer(master, now)).toEqual({ ok: false, error: "not_from_chat" }); // no offer yet
    await chat(ana, sp, now + 1);
    expect(await cancelOffer(stranger, now + 2)).toEqual({ ok: false, error: "not_master" }); // no seat
    expect(await cancelOffer(bruno, now + 2)).toEqual({ ok: false, error: "not_master" }); // in the room, not its master
    await placeBid(bruno, sp + 1, now + 3); // from the bid box
    expect(await cancelOffer(master, now + 4)).toEqual({ ok: false, error: "not_from_chat" });
    // The countdown has ended: the sale is due, so there's nothing left to cancel.
    await chat(ana, sp + 2, now + 5);
    const end = now + 5 + AUCTION_MS;
    expect(await cancelOffer(master, end)).toEqual({ ok: false, error: "no_auction" });
    expect(await closeAuction(roomId, end)).toBe(true);
    expect(await cancelOffer(master, end + 1)).toEqual({ ok: false, error: "no_auction" }); // a break
    expect(await cancelOffer(bruno, end + 1)).toEqual({ ok: false, error: "not_master" }); // still checked first
  });

  test("walks back one offer at a time while the current one came from the chat, restarting the countdown each time", async () => {
    const { roomId, master, now, sp, ana, bruno, anaName, brunoName } = await cancelGame();
    await placeBid(bruno, sp, now + 1); // bid box
    await chat(ana, sp + 10, now + 2);
    await chat(bruno, sp + 20, now + 3);
    expect(await offersLeft(roomId)).toBe(2);

    expect(await cancelOffer(master, now + 4_000)).toEqual({
      ok: true,
      roomId,
      cancelled: { name: brunoName, amount: sp + 20 },
      restored: { name: anaName, amount: sp + 10 },
    });
    expect(await running(roomId, now + 4_000)).toMatchObject({
      offer: sp + 10,
      bidder: { userId: ana, name: anaName },
      offerFrom: "chat",
      endsAt: now + 4_000 + AUCTION_MS,
    });
    expect(Number(await redis.zscore(AUCTION_ENDS_KEY, roomId))).toBe(now + 4_000 + AUCTION_MS);

    expect(await cancelOffer(master, now + 5_000)).toMatchObject({ ok: true, restored: { name: brunoName, amount: sp } });
    expect(await running(roomId, now + 5_000)).toMatchObject({ offer: sp, bidder: { userId: bruno }, offerFrom: "bid_box", endsAt: now + 5_000 + AUCTION_MS });
    // A bid box offer is current again: it stays.
    expect(await cancelOffer(master, now + 6_000)).toEqual({ ok: false, error: "not_from_chat" });
    expect(await offersLeft(roomId)).toBe(0);

    // The restored offer is a real one: it buys the card.
    expect(await closeAuction(roomId, now + 5_000 + AUCTION_MS)).toBe(true);
    expect(await auctionState(roomId)).toMatchObject({ status: "sold", buyer: { userId: bruno }, price: sp });
  });

  test("with no earlier offer, the auction has none again, and a new offer starts from the starting price", async () => {
    const { roomId, master, now, sp, ana, bruno, anaName } = await cancelGame();
    await chat(ana, sp + 50, now + 1);
    expect(await cancelOffer(master, now + 2)).toEqual({ ok: true, roomId, cancelled: { name: anaName, amount: sp + 50 }, restored: null });
    expect(await running(roomId, now + 2)).toMatchObject({ offer: null, bidder: null, offerFrom: null, endsAt: now + 2 + AUCTION_MS });
    expect(await cancelOffer(master, now + 3)).toEqual({ ok: false, error: "not_from_chat" });
    expect(await placeBid(bruno, sp, now + 4)).toEqual({ ok: true, roomId });
  });

  test("a cancel and an offer at the same moment apply one after the other, never interleaved", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, master, now, sp, ana, bruno } = await cancelGame();
      await placeBid(bruno, sp, now + 1);
      await chat(ana, sp + 10, now + 2);
      // The master's own bid box offer races their cancel of Ana's.
      const [cancel, bid] = await Promise.all([cancelOffer(master, now + 3), placeBid(master, sp + 20, now + 3)]);
      expect(bid).toEqual({ ok: true, roomId });
      expect(await running(roomId, now + 3)).toMatchObject({ offer: sp + 20, bidder: { userId: master }, offerFrom: "bid_box" });
      if (cancel.ok) {
        // The cancel went first: Ana's offer is gone, and the bid replaced Bruno's.
        expect(await redis.lrange(offersKey(roomId), 0, -1)).toHaveLength(1);
      } else {
        // The bid went first: the current offer is from the bid box, so nothing is cancelled.
        expect(cancel).toEqual({ ok: false, error: "not_from_chat" });
        expect(await redis.lrange(offersKey(roomId), 0, -1)).toHaveLength(2);
      }
    }
  });

  test("the list of earlier offers goes with the auction: after the sale, and when the room closes", async () => {
    const { roomId, now, sp, ana, bruno } = await cancelGame();
    await placeBid(bruno, sp, now + 1);
    await chat(ana, sp + 1, now + 2);
    expect(await offersLeft(roomId)).toBe(1);
    expect(await closeAuction(roomId, now + 2 + AUCTION_MS)).toBe(true);
    expect(await redis.exists(offersKey(roomId))).toBe(0);

    const game = await cancelGame();
    await placeBid(game.bruno, game.sp, game.now + 1);
    await chat(game.ana, game.sp + 1, game.now + 2);
    await dropAuction(game.roomId);
    expect(await redis.exists(offersKey(game.roomId))).toBe(0);
  });
});
