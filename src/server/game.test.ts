import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { db } from "@/db";
import { gamePlayers, games, items, sales, users } from "@/db/schema";
import { redis } from "@/lib/redis";
import { auctionKey, auctionState, BREAK_MS, closeAuction, dropAuction, overdueBreaks, placeBid, TURN_STARTS_KEY } from "./auction";
import { endGame, gameState, nextTurn, seedBreaks, startGame, startTurnAfterBreak } from "./game";
import { banMember, unbanMember } from "./moderation";
import { createRoom, joinRoom, leaveRoom, seatedMembers } from "./rooms";
import { score } from "./scoring";

// Every test signs up its own players and rooms. Items are the 34 seeded by migration 0005.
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

/** A room with a game started at `now`: turn 1's auction runs. */
async function newGame(seated = 2, now = Date.now()) {
  const room = await newRoom(seated);
  expect(await startGame(room.master, now)).toEqual({ ok: true, roomId: room.roomId });
  const [game] = await db.select({ id: games.id }).from(games).where(and(eq(games.roomId, room.roomId), eq(games.status, "running")));
  return { ...room, gameId: game.id, now };
}

/** Lets the running turn's countdown run out and closes it, at its end time. Returns that time. */
async function finishTurn(roomId: string) {
  const state = await auctionState(roomId);
  if (state.status !== "running") throw new Error(`expected a running auction, got ${state.status}`);
  expect(await closeAuction(roomId, state.endsAt)).toBe(true);
  return state.endsAt;
}

const setMoney = (gameId: string, userIds: string[], money: number) =>
  db
    .update(gamePlayers)
    .set({ money })
    .where(and(eq(gamePlayers.gameId, gameId), sql`${gamePlayers.userId} IN ${userIds}`));
const unsoldIn = (gameId: string) =>
  db
    .select()
    .from(items)
    .where(sql`${items.id} NOT IN (SELECT item_id FROM sales WHERE game_id = ${gameId})`)
    .orderBy(items.startingPrice, items.id);
/** Records sales of these cards to the player, as if earlier turns had sold them. */
const give = (gameId: string, roomId: string, userId: string, itemIds: string[]) =>
  db.insert(sales).values(itemIds.map((itemId) => ({ id: randomUUID(), gameId, roomId, itemId, buyerId: userId, markedId: userId, price: 1 })));
const cardsOf = (gameId: string, userId: string) =>
  db
    .select({ family: items.family, points: items.points })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .where(and(eq(sales.gameId, gameId), eq(sales.buyerId, userId)));
const statuses = async (roomId: string) => (await seatedMembers(roomId)).map((m) => m.status);
const end = (gameId: string) => db.transaction((tx) => endGame(tx, gameId));
async function running(roomId: string) {
  const state = await auctionState(roomId);
  if (state.status !== "running") throw new Error(`expected a running auction, got ${state.status}`);
  return state;
}
const gameRow = (gameId: string) => db.select().from(games).where(eq(games.id, gameId)).then(([g]) => g);
const breakOf = (roomId: string) => redis.zscore(TURN_STARTS_KEY, roomId).then((s) => (s === null ? null : Number(s)));
const auctionOn = async (roomId: string) => (await redis.exists(auctionKey(roomId))) === 1;

describe("startGame", () => {
  test("every seated player joins with $800, and turn 1 starts at once", async () => {
    const now = Date.now();
    const { roomId, gameId, players } = await newGame(3, now);

    const rows = await db.select({ userId: gamePlayers.userId, money: gamePlayers.money }).from(gamePlayers).where(eq(gamePlayers.gameId, gameId));
    expect(rows.map((r) => [r.userId, r.money]).sort()).toEqual(players.map((p) => [p, 800]).sort());
    expect((await seatedMembers(roomId)).map((m) => [m.userId, m.money, m.points, m.families, m.status])).toEqual(
      players.map((p) => [p, 800, 0, [], "playing"]),
    );
    expect(await auctionState(roomId, now)).toMatchObject({ status: "running", offer: null });
    expect(await gameState(roomId, now)).toEqual({ status: "running", id: gameId, turn: 1, cardsLeft: 34, breakEndsAt: null, serverNow: now });
  });

  test("only the room master can start a game, and a player without a seat can't", async () => {
    const { master, players } = await newRoom(2);
    const [stranger] = await newPlayers(1);
    expect(await startGame(players[1])).toEqual({ ok: false, error: "not_master" });
    expect(await startGame(stranger)).toEqual({ ok: false, error: "not_master" });
    expect(await startGame(master)).toMatchObject({ ok: true });
  });

  test("needs 2 seated players", async () => {
    const { roomId, master } = await newRoom(1);
    expect(await startGame(master)).toEqual({ ok: false, error: "too_few_players" });
    expect(await gameState(roomId)).toEqual({ status: "none" });
  });

  test("a running game refuses another start, checked before the seat count", async () => {
    const { master, players } = await newGame(2);
    await leaveRoom(players[1]);
    expect(await startGame(master)).toEqual({ ok: false, error: "running" });
  });

  test("two starts at the same moment start one game", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, master } = await newRoom(2);
      const results = await Promise.all([startGame(master), startGame(master)]);
      expect(results).toEqual(expect.arrayContaining([{ ok: true, roomId }, { ok: false, error: "running" }]));
      expect(await db.select().from(games).where(eq(games.roomId, roomId))).toHaveLength(1);
    }
  });

  test("a second game starts fresh: $800, no cards, 0 points, and every card is up again", async () => {
    const { roomId, gameId, master, players } = await newGame(2);
    const t = await finishTurn(roomId);
    await setMoney(gameId, players, 0); // nobody can pay: the next turn ends the game
    expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
    expect((await gameRow(gameId)).status).toBe("finished");

    const now = Date.now();
    expect(await startGame(master, now)).toEqual({ ok: true, roomId });
    expect(await gameState(roomId, now)).toMatchObject({ status: "running", turn: 1, cardsLeft: 34 });
    expect((await seatedMembers(roomId)).map((m) => [m.money, m.points, m.families, m.status])).toEqual(
      players.map(() => [800, 0, [], "playing"]),
    );
  });
});

describe("the break", () => {
  test("a sale starts a 30-second break, and the next turn starts when it ends", async () => {
    const { roomId, gameId } = await newGame(2);
    const t = await finishTurn(roomId);
    expect(await breakOf(roomId)).toBe(t + BREAK_MS);
    expect(await gameState(roomId, t)).toEqual({ status: "running", id: gameId, turn: 1, cardsLeft: 33, breakEndsAt: t + BREAK_MS, serverNow: t });

    expect(await overdueBreaks(t + BREAK_MS - 1)).not.toContain(roomId);
    expect(await overdueBreaks(t + BREAK_MS)).toContain(roomId);
    expect(await startTurnAfterBreak(roomId, t + BREAK_MS)).toBe("started");
    expect(await breakOf(roomId)).toBeNull();
    expect(await gameState(roomId, t + BREAK_MS)).toMatchObject({ turn: 2, cardsLeft: 33, breakEndsAt: null });
    expect(await auctionState(roomId)).toMatchObject({ status: "running", endsAt: t + BREAK_MS + 10_000 });
  });

  test("Next card starts the next turn at once, for the room master, during a break only", async () => {
    const { roomId, master, players } = await newGame(2);
    expect(await nextTurn(master)).toEqual({ ok: false, error: "no_break" }); // a turn is running
    const t = await finishTurn(roomId);
    expect(await nextTurn(players[1], t + 1)).toEqual({ ok: false, error: "not_master" });

    expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
    expect(await breakOf(roomId)).toBeNull();
    expect(await gameState(roomId)).toMatchObject({ turn: 2, breakEndsAt: null });
    expect(await nextTurn(master, t + 2)).toEqual({ ok: false, error: "no_break" });
  });

  test("Next card with no game running is no_break", async () => {
    const { master } = await newRoom(2);
    expect(await nextTurn(master)).toEqual({ ok: false, error: "no_break" });
  });

  test("two Next cards at the same moment start one turn", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, master } = await newGame(2);
      const t = await finishTurn(roomId);
      const results = await Promise.all([nextTurn(master, t + 1), nextTurn(master, t + 1)]);
      expect(results).toEqual(expect.arrayContaining([{ ok: true, roomId }, { ok: false, error: "no_break" }]));
      expect(await gameState(roomId)).toMatchObject({ turn: 2 });
    }
  });

  test("Next card racing the sweep starts one turn", async () => {
    for (let i = 0; i < 5; i++) {
      const { roomId, master } = await newGame(2);
      const t = await finishTurn(roomId);
      const [next, swept] = await Promise.all([nextTurn(master, t + BREAK_MS), startTurnAfterBreak(roomId, t + BREAK_MS)]);
      // Exactly one of them claimed the break.
      expect([next.ok, swept === "started"].filter(Boolean)).toHaveLength(1);
      expect(next.ok || next.error === "no_break").toBe(true);
      expect(await gameState(roomId)).toMatchObject({ turn: 2, breakEndsAt: null });
    }
  });

  test("a lost break is given back when the server starts: it ends at once", async () => {
    // Far ahead of the clock, so a sweep in another test file never takes these breaks.
    const now = Date.now() + 3_600_000;
    const lost = await newGame(2);
    const t = await finishTurn(lost.roomId);
    await redis.zrem(TURN_STARTS_KEY, lost.roomId); // the crash between the sale's commit and the break
    const inTurn = await newGame(2);
    const inBreak = await newGame(2);
    const breakEnd = (await finishTurn(inBreak.roomId)) + BREAK_MS;

    await seedBreaks(now);
    expect(await breakOf(lost.roomId)).toBe(now);
    expect(await breakOf(inTurn.roomId)).toBeNull(); // its auction is running
    expect(await breakOf(inBreak.roomId)).toBe(breakEnd); // kept as it was
    expect(await startTurnAfterBreak(lost.roomId, now)).toBe("started");
    expect(t).toBeLessThan(now);
  });
});

describe("who can play", () => {
  test("a player with 4 cards is done: never marked again, and their offers are not_playing", async () => {
    const { roomId, gameId, master, players } = await newGame(3);
    let t = await finishTurn(roomId);
    const done = players[2];
    const have = (await cardsOf(gameId, done)).length;
    await give(gameId, roomId, done, (await unsoldIn(gameId)).slice(0, 4 - have).map((i) => i.id));
    expect(await statuses(roomId)).toEqual(["playing", "playing", "done"]);

    // The other two play on (at most 3 cards each after these turns), and the done player is never marked.
    for (let turn = 0; turn < 3; turn++) {
      expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
      const { marked, item } = await running(roomId);
      expect(marked.userId).not.toBe(done);
      expect(await placeBid(done, item.startingPrice)).toEqual({ ok: false, error: "not_playing" });
      t = await finishTurn(roomId);
    }
    expect((await cardsOf(gameId, done)).length).toBe(4);
  });

  test("a player who can't pay any card left is out: never marked, and their offers are not_playing", async () => {
    const { roomId, gameId, master, players } = await newGame(3);
    const t = await finishTurn(roomId);
    const broke = players[2];
    const cheapest = (await unsoldIn(gameId))[0].startingPrice;
    await setMoney(gameId, [broke], cheapest); // exactly the cheapest card's price still plays
    expect((await statuses(roomId))[2]).toBe("playing");
    await setMoney(gameId, [broke], cheapest - 1);
    expect(await statuses(roomId)).toEqual(["playing", "playing", "out"]);

    expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
    expect((await running(roomId)).marked.userId).not.toBe(broke);
    expect(await placeBid(broke, cheapest - 1)).toEqual({ ok: false, error: "not_playing" });
  });
});

describe("the end", () => {
  test("the sale that leaves fewer than 2 active players ends the game in its transaction: no break, results saved", async () => {
    const { roomId, gameId, players } = await newGame(2);
    const { marked, item, endsAt } = await running(roomId);
    const other = players.find((p) => p !== marked.userId)!;
    // The marked player has 3 cards: the forced bid gives them their 4th, and only the other player can still play.
    await give(gameId, roomId, marked.userId, (await unsoldIn(gameId)).filter((i) => i.id !== item.id).slice(0, 3).map((i) => i.id));

    expect(await closeAuction(roomId, endsAt)).toBe(true);
    const game = await gameRow(gameId);
    expect(game.status).toBe("finished");
    expect(game.endedAt).not.toBeNull();
    expect(await breakOf(roomId)).toBeNull();
    expect(await auctionOn(roomId)).toBe(false);
    expect(await gameState(roomId)).toEqual({
      status: "finished",
      id: gameId,
      results: [
        { userId: marked.userId, name: marked.name, place: 1, money: 800 - item.startingPrice, ...score(await cardsOf(gameId, marked.userId)), decidedByMoney: false },
        { userId: other, name: expect.any(String), place: 2, points: 0, money: 800, families: [], decidedByMoney: false },
      ],
    });
    // No game runs: money, points and cards leave the member list.
    expect((await seatedMembers(roomId)).map((m) => [m.money, m.points, m.families, m.status])).toEqual([
      [null, null, null, null],
      [null, null, null, null],
    ]);
  });

  test("the ranking: more points first, a tie on points goes to more money, a tie on both shares the place; banned players aren't ranked", async () => {
    const { roomId, gameId, players } = await newGame(5);
    await dropAuction(roomId); // no turn runs: the cards below are the whole game
    const [p1, p2, p3, p4, banned] = players;
    const all = await db.select().from(items).orderBy(items.id);
    const [s1, s2, s3] = all.filter((i) => i.points === 80);
    const [a1, a2] = all.filter((i) => i.points === 60);
    // One card each, so no family bonus: points are the card's.
    for (const [userId, item, money] of [[p1, s1, 500], [p2, s2, 400], [p3, a1, 300], [p4, a2, 300], [banned, s3, 800]] as const) {
      await give(gameId, roomId, userId, [item.id]);
      await setMoney(gameId, [userId], money);
    }
    await db.update(gamePlayers).set({ banned: true }).where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.userId, banned)));

    expect(await end(gameId)).toBe(true);
    const one = (item: typeof s1) => [{ family: item.family, count: 1, bonus: 0 }];
    expect(await gameState(roomId)).toEqual({
      status: "finished",
      id: gameId,
      results: [
        { userId: p1, name: "player 1", place: 1, points: 80, money: 500, families: one(s1), decidedByMoney: true },
        { userId: p2, name: "player 2", place: 2, points: 80, money: 400, families: one(s2), decidedByMoney: true },
        { userId: p3, name: "player 3", place: 3, points: 60, money: 300, families: one(a1), decidedByMoney: false },
        { userId: p4, name: "player 4", place: 3, points: 60, money: 300, families: one(a2), decidedByMoney: false },
      ],
    });
    const [bannedRow] = await db.select().from(gamePlayers).where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.userId, banned)));
    expect([bannedRow.points, bannedRow.place]).toEqual([null, null]);
  });

  test("ending twice writes once, also when both run at the same moment", async () => {
    const { roomId, gameId, players } = await newGame(2);
    await dropAuction(roomId);
    const stored = () => db.select({ userId: gamePlayers.userId, points: gamePlayers.points, place: gamePlayers.place }).from(gamePlayers).where(eq(gamePlayers.gameId, gameId)).orderBy(gamePlayers.userId);
    expect(await end(gameId)).toBe(true);
    const [game, results] = [await gameRow(gameId), await stored()];
    expect(results.every((r) => r.place === 1 && r.points === 0)).toBe(true);

    // A card that would change the ranking if the end ran again.
    await give(gameId, roomId, players[1], [(await unsoldIn(gameId))[0].id]);
    expect(await end(gameId)).toBe(false);
    expect(await gameRow(gameId)).toEqual(game);
    expect(await stored()).toEqual(results);

    const racing = await newGame(2);
    await dropAuction(racing.roomId);
    expect((await Promise.all([end(racing.gameId), end(racing.gameId)])).sort()).toEqual([false, true]);
  });
});

describe("when no turn can start", () => {
  test("nobody can pay a card left: the game ends, with its results", async () => {
    const { roomId, gameId, master, players } = await newGame(2);
    const t = await finishTurn(roomId);
    const [buyer] = await db.select({ userId: sales.buyerId }).from(sales).where(eq(sales.gameId, gameId));
    await setMoney(gameId, players, 0);

    expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
    const game = await gameRow(gameId);
    expect(game.status).toBe("finished");
    expect(game.endedAt).not.toBeNull();
    expect(await auctionOn(roomId)).toBe(false);
    const state = await gameState(roomId);
    expect(state.status === "finished" && state.results.map((r) => [r.userId, r.place])).toEqual([
      [buyer.userId, 1],
      [players.find((p) => p !== buyer.userId), 2],
    ]);
  });

});

describe("leaving, bans and late arrivals", () => {
  const placesOf = async (roomId: string) => {
    const state = await gameState(roomId);
    return state.status === "finished" ? state.results.map((r) => [r.userId, r.place]) : state.status;
  };

  test("a player who joined during the game watches: never marked, and their offers are not_playing", async () => {
    const { roomId, code, master } = await newGame(2);
    const [late] = await newPlayers(1);
    await joinRoom(late, code);
    expect(await statuses(roomId)).toEqual(["playing", "playing", "watching"]);
    for (let turn = 0; turn < 3; turn++) {
      const { marked, item } = await running(roomId);
      expect(marked.userId).not.toBe(late);
      expect(await placeBid(late, item.startingPrice)).toEqual({ ok: false, error: "not_playing" });
      expect(await nextTurn(master, (await finishTurn(roomId)) + 1)).toEqual({ ok: true, roomId });
    }
  });

  test("a player who comes back during the game has their money and cards, and the mark follows their new seat", async () => {
    const { roomId, code, gameId, master, players } = await newGame(3);
    const [, back, third] = players;
    const t = await finishTurn(roomId);
    await give(gameId, roomId, back, [(await unsoldIn(gameId))[0].id]);
    await setMoney(gameId, [back], 555);
    const before = (await seatedMembers(roomId)).find((m) => m.userId === back);

    await leaveRoom(back);
    expect(await joinRoom(back, code)).toMatchObject({ ok: true });
    // Seated last now, and back in the game as they were.
    expect((await seatedMembers(roomId)).map((m) => m.userId)).toEqual([master, third, back]);
    expect((await seatedMembers(roomId)).at(-1)).toEqual(before);

    // A later sale marked the room master: the mark goes to the third seat, then to the one who came back.
    await db.insert(sales).values({ id: randomUUID(), gameId, roomId, itemId: (await unsoldIn(gameId))[0].id, buyerId: master, markedId: master, price: 1 });
    expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
    expect((await running(roomId)).marked.userId).toBe(third);
    expect(await nextTurn(master, (await finishTurn(roomId)) + 1)).toEqual({ ok: true, roomId });
    expect((await running(roomId)).marked.userId).toBe(back);
  });

  test("a leave during a break that leaves fewer than 2 active players ends the game at once, the leaver ranked", async () => {
    const { roomId, gameId, code, players } = await newGame(2);
    const [late] = await newPlayers(1);
    await joinRoom(late, code); // watching: doesn't count
    await finishTurn(roomId);
    await leaveRoom(players[1]);

    const game = await gameRow(gameId);
    expect(game.status).toBe("finished");
    expect(game.endedAt).not.toBeNull();
    expect(await breakOf(roomId)).toBeNull();
    // The leaver is ranked too.
    expect(((await placesOf(roomId)) as string[][]).map(([userId]) => userId).sort()).toEqual([...players].sort());
  });

  test("a leave during an auction waits for the sale, and the sale ends the game", async () => {
    const { roomId, gameId, players } = await newGame(2);
    const { marked, endsAt } = await running(roomId);
    const leaver = players.find((p) => p !== marked.userId)!;
    await leaveRoom(leaver);
    expect((await gameRow(gameId)).status).toBe("running");
    expect(await auctionOn(roomId)).toBe(true);

    expect(await closeAuction(roomId, endsAt)).toBe(true);
    expect((await gameRow(gameId)).status).toBe("finished");
    expect(await breakOf(roomId)).toBeNull();
    expect(await placesOf(roomId)).toEqual([
      [marked.userId, 1],
      [leaver, 2],
    ]);
  });

  test("a ban during a break that leaves fewer than 2 active players ends the game; the banned player isn't ranked, and their cards stay sold", async () => {
    const { roomId, gameId, master, players } = await newGame(2);
    const target = players[1];
    await finishTurn(roomId);
    await give(gameId, roomId, target, [(await unsoldIn(gameId))[0].id]);
    const sold = (await cardsOf(gameId, target)).length;

    expect(await banMember(master, target)).toEqual({ ok: true, roomId });
    expect((await gameRow(gameId)).status).toBe("finished");
    expect(await breakOf(roomId)).toBeNull();
    expect(await placesOf(roomId)).toEqual([[master, 1]]);
    expect((await cardsOf(gameId, target)).length).toBe(sold);
  });

  test("a banned player is out of the game for good: unbanned and back, they watch", async () => {
    const { roomId, code, gameId, master, players } = await newGame(3);
    const target = players[2];
    const t = await finishTurn(roomId);
    expect(await banMember(master, target)).toMatchObject({ ok: true });
    expect((await gameRow(gameId)).status).toBe("running"); // 2 players can still play

    expect(await unbanMember(master, target)).toMatchObject({ ok: true });
    expect(await joinRoom(target, code)).toMatchObject({ ok: true });
    expect(await statuses(roomId)).toEqual(["playing", "playing", "watching"]);
    expect((await seatedMembers(roomId)).at(-1)).toMatchObject({ money: null, points: null, families: null });
    expect(await nextTurn(master, t + 1)).toEqual({ ok: true, roomId });
    const { marked, item } = await running(roomId);
    expect(marked.userId).not.toBe(target);
    expect(await placeBid(target, item.startingPrice)).toEqual({ ok: false, error: "not_playing" });

    await dropAuction(roomId);
    await end(gameId);
    expect(((await placesOf(roomId)) as string[][]).map(([userId]) => userId)).not.toContain(target);
  });

  test("a room that closes during a turn abandons its game: no results, and its auction leaves Redis", async () => {
    const { roomId, gameId, players } = await newGame(2);
    const { endsAt } = await running(roomId);
    for (const p of players) await leaveRoom(p);

    const game = await gameRow(gameId);
    expect(game.status).toBe("abandoned");
    expect(game.endedAt).not.toBeNull();
    expect(await auctionOn(roomId)).toBe(false);
    expect(await closeAuction(roomId, endsAt)).toBe(false);
    const rows = await db.select({ points: gamePlayers.points, place: gamePlayers.place }).from(gamePlayers).where(eq(gamePlayers.gameId, gameId));
    expect(rows).toEqual([
      { points: null, place: null },
      { points: null, place: null },
    ]);
    expect(await gameState(roomId)).toEqual({ status: "none" });
  });

  test("everyone leaving during a break: the leave that left one player finished the game with results, and no turn starts", async () => {
    const { roomId, gameId, players } = await newGame(2);
    const t = await finishTurn(roomId);
    for (const p of players) await leaveRoom(p);
    // Abandoned only when the room closes on a running game, which only an auction can hold off.
    expect((await gameRow(gameId)).status).toBe("finished");
    const places = await db.select({ place: gamePlayers.place }).from(gamePlayers).where(eq(gamePlayers.gameId, gameId));
    expect(places.map((p) => p.place).sort()).toEqual([1, 2]); // the turn's buyer has a card's points
    expect(await breakOf(roomId)).toBeNull();
    await redis.zadd(TURN_STARTS_KEY, t + BREAK_MS, roomId); // as if a break had outlived it
    expect(await startTurnAfterBreak(roomId, t + BREAK_MS)).toBe("none");
    expect(await auctionOn(roomId)).toBe(false);
    expect(await breakOf(roomId)).toBeNull();
  });
});
