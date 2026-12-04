import { randomUUID } from "node:crypto";
import { and, asc, eq, ne } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { items, rooms, roomWallets, sales, users } from "@/db/schema";
import { redis } from "@/lib/redis";
import { AUCTION_ENDS_KEY, AUCTION_MS, auctionKey, auctionState, closeAuction, placeBid, startAuction } from "./auction";
import { banMember, muteMember } from "./moderation";
import { createRoom, joinRoom, leaveRoom, seatedMembers } from "./rooms";

// Every test signs up its own players and rooms. Items are the 34 seeded by migration 0005, shared by all rooms.
async function newPlayers(count: number) {
  const rows = await db
    .insert(users)
    .values(Array.from({ length: count }, (_, i) => ({ name: `player ${i + 1}` })))
    .returning({ id: users.id });
  return rows.map((r) => r.id);
}

/** A room with `seated` players in seat order, the room master first. */
async function newRoom(seated = 2) {
  const players = await newPlayers(seated);
  const created = await createRoom(players[0]);
  if (!created.ok) throw new Error("setup: createRoom failed");
  for (const id of players.slice(1)) await joinRoom(id, created.code);
  return { roomId: created.roomId, code: created.code, master: players[0], players };
}

const setMoney = (roomId: string, userIds: string[], money: number) =>
  Promise.all(
    userIds.map((userId) =>
      db.update(roomWallets).set({ money }).where(and(eq(roomWallets.roomId, roomId), eq(roomWallets.userId, userId))),
    ),
  );

/** Records sales of these items in the room, as if earlier auctions had sold them. */
const sell = (roomId: string, buyerId: string, itemIds: string[]) =>
  db.insert(sales).values(itemIds.map((itemId) => ({ id: randomUUID(), roomId, itemId, buyerId, markedId: buyerId, price: 1 })));

const allItems = () => db.select().from(items).orderBy(asc(items.startingPrice), asc(items.id));
const salesIn = (roomId: string) => db.select().from(sales).where(eq(sales.roomId, roomId));
const moneyAndItems = async (roomId: string) => (await seatedMembers(roomId)).map((m) => [m.userId, m.money, m.items]);

async function running(roomId: string, now = Date.now()) {
  const state = await auctionState(roomId, now);
  if (state.status !== "running") throw new Error(`expected a running auction, got ${state.status}`);
  return state;
}

/** Starts an auction at `now`, lets its countdown run out, and closes it. Returns who was marked. */
async function runAuction(callerId: string, roomId: string, now: number) {
  expect(await startAuction(callerId, now)).toEqual({ ok: true, roomId });
  const { marked } = await running(roomId, now);
  expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
  return marked.userId;
}

/** The player seated after `userId`, wrapping from the last seat to the first. */
const after = (players: string[], userId: string) => players[(players.indexOf(userId) + 1) % players.length];

describe("startAuction", () => {
  test("a new auction has an item, a marked player, no offer yet, and 10 seconds on the clock", async () => {
    const { roomId, master, players } = await newRoom(2);
    const now = Date.now();
    expect(await startAuction(master, now)).toEqual({ ok: true, roomId });

    const state = await running(roomId, now);
    const [item] = await db.select().from(items).where(eq(items.id, state.item.id));
    expect(state).toEqual({
      status: "running",
      id: expect.any(String),
      item: { id: item.id, name: item.name, family: item.family, startingPrice: item.startingPrice },
      marked: { userId: expect.any(String), name: expect.stringMatching(/^player [12]$/) },
      offer: null,
      bidder: null,
      endsAt: now + AUCTION_MS,
      serverNow: now,
    });
    expect(players).toContain(state.marked.userId);
    // The closer finds it by its end time.
    expect(Number(await redis.zscore(AUCTION_ENDS_KEY, roomId))).toBe(now + AUCTION_MS);
  });

  test("only the room master can start, and a player without a seat can't", async () => {
    const { master, players } = await newRoom(2);
    const [stranger] = await newPlayers(1);
    expect(await startAuction(players[1])).toEqual({ ok: false, error: "not_master" });
    expect(await startAuction(stranger)).toEqual({ ok: false, error: "not_master" });
    expect(await startAuction(master)).toMatchObject({ ok: true });
  });

  test("needs 2 seated players", async () => {
    const { master } = await newRoom(1);
    expect(await startAuction(master)).toEqual({ ok: false, error: "too_few_players" });
  });

  test("a running auction refuses another start, checked before the seat count", async () => {
    const { roomId, master, players } = await newRoom(2);
    expect(await startAuction(master)).toMatchObject({ ok: true });
    const { id } = await running(roomId);

    await leaveRoom(players[1]); // the auction goes on with one player seated
    expect(await startAuction(master)).toEqual({ ok: false, error: "running" });
    expect((await running(roomId)).id).toBe(id);
  });

  test("no_items once every item is sold in the room", async () => {
    const { roomId, master } = await newRoom(2);
    await sell(roomId, master, (await allItems()).map((i) => i.id));
    expect(await startAuction(master)).toEqual({ ok: false, error: "no_items" });
    expect(await auctionState(roomId)).toMatchObject({ status: "sold" });
  });

  test("nobody_can_pay when no seated player has the starting price of any item left", async () => {
    const { roomId, master, players } = await newRoom(2);
    const [cheapest] = await allItems();
    await setMoney(roomId, players, cheapest.startingPrice - 1);
    expect(await startAuction(master)).toEqual({ ok: false, error: "nobody_can_pay" });
    expect(await redis.exists(auctionKey(roomId))).toBe(0);
  });

  test("picks only an item not sold in the room that a seated player can pay", async () => {
    const { roomId, master, players } = await newRoom(2);
    const all = await allItems();
    const cheap = all[0];
    const dear = all.at(-1)!;
    expect(dear.startingPrice).toBeGreaterThan(cheap.startingPrice);
    // Two items left: the cheapest and the dearest. Nobody can pay the dearest.
    await sell(roomId, master, all.filter((i) => i !== cheap && i !== dear).map((i) => i.id));
    await setMoney(roomId, players, dear.startingPrice - 1);

    expect(await startAuction(master)).toMatchObject({ ok: true });
    expect((await running(roomId)).item.id).toBe(cheap.id);
  });

  test("two starts at the same moment open one auction", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, master } = await newRoom(2);
      const results = await Promise.all([startAuction(master), startAuction(master)]);
      expect(results).toEqual(expect.arrayContaining([{ ok: true, roomId }, { ok: false, error: "running" }]));
      expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).not.toBeNull();
    }
  });
});

describe("the mark", () => {
  test("the first auction marks a random seated player", async () => {
    const seats = new Set<number>();
    // 2 players per room, 20 rooms: both seats get the first mark unless the draw is broken (odds 2^-19).
    for (let i = 0; i < 20; i++) {
      const { roomId, master, players } = await newRoom(2);
      await startAuction(master);
      seats.add(players.indexOf((await running(roomId)).marked.userId));
    }
    expect(seats).toEqual(new Set([0, 1]));
  });

  test("the first auction marks only a player who can pay", async () => {
    const { roomId, master, players } = await newRoom(3);
    await setMoney(roomId, [players[0], players[2]], 0);
    await startAuction(master);
    expect((await running(roomId)).marked.userId).toBe(players[1]);
  });

  test("then the mark moves in seat order and wraps around (AC-14)", async () => {
    const { roomId, master, players } = await newRoom(3);
    const now = Date.now();
    const marks = [];
    for (let i = 0; i < 4; i++) marks.push(await runAuction(master, roomId, now + i * AUCTION_MS));
    for (let i = 1; i < 4; i++) expect(marks[i]).toBe(after(players, marks[i - 1]));
  });

  test("a player who can't pay is skipped", async () => {
    const { roomId, master, players } = await newRoom(3);
    const now = Date.now();
    const first = await runAuction(master, roomId, now);
    const broke = after(players, first);
    await setMoney(roomId, [broke], 0);
    expect(await runAuction(master, roomId, now + AUCTION_MS)).toBe(after(players, broke));
  });

  test("follows the last sale's marked player, not its buyer", async () => {
    const { roomId, master, players } = await newRoom(3);
    const [item] = await allItems();
    // As if the third seat outbid the marked first seat: after the buyer would wrap to the first seat.
    await db.insert(sales).values({ id: randomUUID(), roomId, itemId: item.id, buyerId: players[2], markedId: players[0], price: item.startingPrice });
    expect(await startAuction(master)).toMatchObject({ ok: true });
    expect((await running(roomId)).marked.userId).toBe(players[1]);
  });

  test("a marked player who left keeps their place: the next seat after it is marked", async () => {
    const { roomId, master, players } = await newRoom(4);
    const [, , third, fourth] = players;
    const now = Date.now();
    // Only the third seat can pay, so the first mark is theirs. Then everyone else has money again.
    await setMoney(roomId, players.filter((p) => p !== third), 0);
    expect(await runAuction(master, roomId, now)).toBe(third);
    await setMoney(roomId, players.filter((p) => p !== third), 500);

    await leaveRoom(third);
    expect(await runAuction(master, roomId, now + AUCTION_MS)).toBe(fourth);
  });
});

describe("closeAuction", () => {
  test("with no offer, the marked player buys at the starting price, once", async () => {
    const { roomId, master, players } = await newRoom(2);
    const now = Date.now();
    await startAuction(master, now);
    const { id, item, marked } = await running(roomId, now);
    const other = players.find((p) => p !== marked.userId)!;

    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
    expect(await salesIn(roomId)).toEqual([
      expect.objectContaining({ id, itemId: item.id, buyerId: marked.userId, markedId: marked.userId, price: item.startingPrice }),
    ]);
    expect(await moneyAndItems(roomId)).toEqual(
      players.map((p) => (p === other ? [p, 500, 0] : [p, 500 - item.startingPrice, 1])),
    );
    // The auction left Redis after the commit, and the state is now the sale.
    expect(await redis.exists(auctionKey(roomId))).toBe(0);
    expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).toBeNull();
    expect(await auctionState(roomId)).toEqual({ status: "sold", id, item, buyer: marked, price: item.startingPrice });
  });

  test("the forced bid binds a marked player who has left", async () => {
    const { roomId, master } = await newRoom(3);
    const now = Date.now();
    await startAuction(master, now);
    const { id, item, marked } = await running(roomId, now);
    await leaveRoom(marked.userId);

    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
    expect(await salesIn(roomId)).toEqual([expect.objectContaining({ id, buyerId: marked.userId, price: item.startingPrice })]);
    const [wallet] = await db
      .select({ money: roomWallets.money })
      .from(roomWallets)
      .where(and(eq(roomWallets.roomId, roomId), eq(roomWallets.userId, marked.userId)));
    expect(wallet.money).toBe(500 - item.startingPrice);
  });

  test("nothing closes before the countdown ends", async () => {
    const { roomId, master } = await newRoom(2);
    const now = Date.now();
    await startAuction(master, now);
    expect(await closeAuction(roomId, now + AUCTION_MS - 1)).toBe(false);
    expect(await salesIn(roomId)).toEqual([]);
    expect((await running(roomId)).endsAt).toBe(now + AUCTION_MS);
  });

  test("two closes at the same moment record one sale", async () => {
    const { roomId, master } = await newRoom(2);
    const now = Date.now();
    await startAuction(master, now);
    const { item } = await running(roomId, now);

    await Promise.all([closeAuction(roomId, now + AUCTION_MS), closeAuction(roomId, now + AUCTION_MS)]);
    expect(await salesIn(roomId)).toHaveLength(1);
    expect((await seatedMembers(roomId)).map((m) => m.money).sort((a, b) => a - b)).toEqual([500 - item.startingPrice, 500]);
  });

  test("closing again after a crash between the commit and Redis changes nothing", async () => {
    const { roomId, master } = await newRoom(2);
    const now = Date.now();
    await startAuction(master, now);
    const saved = await redis.hgetall(auctionKey(roomId));
    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
    const money = await moneyAndItems(roomId);

    // The process died after the sale committed and before the auction left Redis.
    await redis.hset(auctionKey(roomId), saved);
    await redis.zadd(AUCTION_ENDS_KEY, now + AUCTION_MS, roomId);
    expect(await closeAuction(roomId, now + AUCTION_MS + 5_000)).toBe(true);
    expect(await salesIn(roomId)).toHaveLength(1);
    expect(await moneyAndItems(roomId)).toEqual(money);
    expect(await redis.exists(auctionKey(roomId))).toBe(0);
    expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).toBeNull();
  });

  test("an auction whose room closes leaves Redis without a sale", async () => {
    const { roomId, master, players } = await newRoom(2);
    const now = Date.now();
    await startAuction(master, now);
    for (const p of players) await leaveRoom(p);

    expect(await redis.exists(auctionKey(roomId))).toBe(0);
    expect(await redis.zscore(AUCTION_ENDS_KEY, roomId)).toBeNull();
    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(false);
    expect(await salesIn(roomId)).toEqual([]);
    const wallets = await db.select({ money: roomWallets.money }).from(roomWallets).where(and(eq(roomWallets.roomId, roomId), ne(roomWallets.money, 500)));
    expect(wallets).toEqual([]);
  });
});

describe("placeBid", () => {
  /** A room of 3 with a running auction started at `now`, and a bidder who is neither the room master nor marked. */
  async function biddingRoom() {
    const room = await newRoom(3);
    const now = Date.now();
    await startAuction(room.master, now);
    const auction = await running(room.roomId, now);
    const marked = auction.marked.userId;
    const bidder = room.players.find((p) => p !== marked && p !== room.master)!;
    const other = room.players.find((p) => p !== marked && p !== bidder)!; // the master, unless the master is marked
    return { ...room, now, auction, sp: auction.item.startingPrice, marked, bidder, other };
  }

  const walletOf = (roomId: string, userId: string) =>
    db
      .select({ money: roomWallets.money })
      .from(roomWallets)
      .where(and(eq(roomWallets.roomId, roomId), eq(roomWallets.userId, userId)))
      .then(([w]) => w.money);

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

  test("no_seat for a player without a seat, no_auction in a room without one", async () => {
    const [stranger] = await newPlayers(1);
    expect(await placeBid(stranger, 100)).toEqual({ ok: false, error: "no_seat" });
    const { players } = await newRoom(2);
    expect(await placeBid(players[1], 100)).toEqual({ ok: false, error: "no_auction" });
  });

  test("the first offer at exactly the starting price is accepted and restarts the countdown; one below is too_low", async () => {
    const { roomId, now, sp, bidder } = await biddingRoom();
    expect(await placeBid(bidder, sp - 1, now + 1_000)).toEqual({ ok: false, error: "too_low", offer: null, minimum: sp });

    expect(await placeBid(bidder, sp, now + 3_000)).toEqual({ ok: true, roomId });
    const state = await running(roomId);
    expect(state).toMatchObject({ offer: sp, bidder: { userId: bidder, name: expect.any(String) }, endsAt: now + 3_000 + AUCTION_MS });
    expect(Number(await redis.zscore(AUCTION_ENDS_KEY, roomId))).toBe(now + 3_000 + AUCTION_MS);
    // The old end has passed, but the offer moved it: nothing closes.
    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(false);
  });

  test("after the first offer, a raise must beat it by at least $1", async () => {
    const { roomId, now, sp, bidder, other } = await biddingRoom();
    await placeBid(bidder, sp, now);
    expect(await placeBid(other, sp, now + 1)).toEqual({ ok: false, error: "too_low", offer: sp, minimum: sp + 1 });
    expect(await placeBid(other, sp + 1, now + 2)).toEqual({ ok: true, roomId });
    expect(await running(roomId)).toMatchObject({ offer: sp + 1, bidder: { userId: other } });
  });

  test("too_much above the bidder's money, with their money", async () => {
    const { roomId, now, sp, bidder } = await biddingRoom();
    await setMoney(roomId, [bidder], sp + 5);
    expect(await placeBid(bidder, sp + 6, now)).toEqual({ ok: false, error: "too_much", money: sp + 5 });
    expect(await placeBid(bidder, sp + 5, now)).toEqual({ ok: true, roomId });
  });

  test("refusals come in the spec's order: ended before highest, highest before too_low, too_low before too_much", async () => {
    const { roomId, now, sp, bidder, other } = await biddingRoom();
    await placeBid(bidder, sp, now);
    const endsAt = now + AUCTION_MS;
    expect(await placeBid(bidder, sp + 10, endsAt)).toEqual({ ok: false, error: "ended" }); // also the highest
    expect(await placeBid(bidder, sp - 1, now + 1)).toEqual({ ok: false, error: "highest" }); // also too low
    await setMoney(roomId, [other], 0);
    expect(await placeBid(other, sp, now + 1)).toMatchObject({ ok: false, error: "too_low" }); // also too much
  });

  test("an offer at exactly the end time is ended, by the clock passed in; a millisecond before is accepted", async () => {
    const { roomId, now, sp, bidder, other } = await biddingRoom();
    expect(await placeBid(bidder, sp, now + AUCTION_MS)).toEqual({ ok: false, error: "ended" });
    expect(await placeBid(other, sp, now + AUCTION_MS - 1)).toEqual({ ok: true, roomId });
  });

  test("two offers at the same moment: exactly one is accepted", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, now, sp, bidder, other } = await biddingRoom();
      const results = await Promise.all([placeBid(bidder, sp, now + 1), placeBid(other, sp, now + 1)]);
      expect(results).toEqual(
        expect.arrayContaining([{ ok: true, roomId }, { ok: false, error: "too_low", offer: sp, minimum: sp + 1 }]),
      );
      const winner = results[0].ok ? bidder : other;
      expect(await running(roomId)).toMatchObject({ offer: sp, bidder: { userId: winner } });
    }
  });

  test("the marked player can offer first, raise again after being outbid, and buys at their last offer", async () => {
    const { roomId, now, sp, marked, bidder } = await biddingRoom();
    expect(await placeBid(marked, sp, now)).toEqual({ ok: true, roomId });
    expect(await placeBid(bidder, sp + 1, now + 1)).toEqual({ ok: true, roomId });
    expect(await placeBid(marked, sp + 2, now + 2)).toEqual({ ok: true, roomId });

    expect(await closeAuction(roomId, now + 2 + AUCTION_MS)).toBe(true);
    expect(await salesIn(roomId)).toEqual([expect.objectContaining({ buyerId: marked, markedId: marked, price: sp + 2 })]);
    expect(await walletOf(roomId, marked)).toBe(500 - sp - 2);
    expect(await walletOf(roomId, bidder)).toBe(500);
  });

  test("a lone offer from a player who isn't marked buys the item, and the marked player pays nothing", async () => {
    const { roomId, now, sp, marked, bidder } = await biddingRoom();
    await placeBid(bidder, sp, now);
    expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
    expect(await salesIn(roomId)).toEqual([expect.objectContaining({ buyerId: bidder, markedId: marked, price: sp })]);
    expect(await walletOf(roomId, bidder)).toBe(500 - sp);
    expect(await walletOf(roomId, marked)).toBe(500);
  });

  test("offers are binding: a bidder who leaves, or is banned, still buys", async () => {
    for (const gone of ["left", "banned"] as const) {
      const { roomId, master, now, sp, bidder } = await biddingRoom();
      await placeBid(bidder, sp + 3, now);
      if (gone === "left") await leaveRoom(bidder);
      else expect(await banMember(master, bidder)).toMatchObject({ ok: true });

      expect(await closeAuction(roomId, now + AUCTION_MS)).toBe(true);
      expect(await salesIn(roomId)).toEqual([expect.objectContaining({ buyerId: bidder, price: sp + 3 })]);
      expect(await walletOf(roomId, bidder)).toBe(500 - sp - 3);
    }
  });

  test("a muted player can bid", async () => {
    const { roomId, master, now, sp, bidder } = await biddingRoom();
    expect(await muteMember(master, bidder)).toMatchObject({ ok: true });
    expect(await placeBid(bidder, sp, now)).toEqual({ ok: true, roomId });
  });

  test("an offer racing the closer: once the sweep has claimed the auction, it's ended even before the end time", async () => {
    const { roomId, now, sp, marked, bidder } = await biddingRoom();
    const endsAt = now + AUCTION_MS;
    // The sale waits on the room lock after the claim, as if the offer reached Redis in between.
    const release = await holdRoomLock(roomId);
    const closing = closeAuction(roomId, endsAt);
    await vi.waitFor(async () => expect(await redis.hget(auctionKey(roomId), "closing")).toBe("1"));
    // Its clock read was before the end: only the claim tells it the auction is over.
    expect(await placeBid(bidder, sp, endsAt - 1)).toEqual({ ok: false, error: "ended" });
    await release();

    expect(await closing).toBe(true);
    expect(await salesIn(roomId)).toEqual([expect.objectContaining({ buyerId: marked, price: sp })]);
  });

  test("an offer meant for an auction that closed meanwhile is ended, never applied to the next one", async () => {
    const { roomId, master, now, sp, bidder } = await biddingRoom();
    const hget = redis.hget.bind(redis);
    // placeBid reads which auction it bids on, then the money. Between the two, this one closes and the next starts.
    vi.spyOn(redis, "hget").mockImplementationOnce(async (...args: Parameters<typeof redis.hget>) => {
      const id = await hget(...args);
      await closeAuction(roomId, now + AUCTION_MS);
      await startAuction(master, now + AUCTION_MS);
      return id;
    });
    expect(await placeBid(bidder, sp, now + AUCTION_MS + 1)).toEqual({ ok: false, error: "ended" });
    expect(await running(roomId)).toMatchObject({ offer: null, bidder: null });
    vi.restoreAllMocks();
  });
});
