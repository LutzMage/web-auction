import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { gamePlayers, games, items, roomMembers, rooms, sales, users } from "@/db/schema";
import { redis } from "@/lib/redis";
import { startGame } from "./game";
import { score } from "./scoring";
import { generateRoomCode } from "./room-code";
import { createRoom, currentSeat, getOpenRoom, joinRoom, leaveRoom } from "./rooms";

vi.mock("./room-code", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./room-code")>();
  return { generateRoomCode: vi.fn(actual.generateRoomCode) };
});

// Every test signs up its own players, so tests never share rows or rate-limit keys.
async function newPlayers(count: number) {
  const rows = await db
    .insert(users)
    .values(Array.from({ length: count }, (_, i) => ({ name: `player ${i + 1}` })))
    .returning({ id: users.id });
  return rows.map((r) => r.id);
}

async function newRoom(seated = 1) {
  const [master, ...others] = await newPlayers(seated);
  const created = await createRoom(master);
  if (!created.ok) throw new Error("setup: createRoom failed");
  for (const id of others) expect(await joinRoom(id, created.code)).toMatchObject({ ok: true, code: created.code });
  return { code: created.code, roomId: created.roomId, master, others };
}

async function openSeats(code: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(roomMembers)
    .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
    .where(and(eq(rooms.code, code), isNull(rooms.closedAt), isNull(roomMembers.leftAt)));
  return row.n;
}

describe("createRoom", () => {
  test("gives the creator the first seat and the room master badge", async () => {
    const [player] = await newPlayers(1);
    const result = await createRoom(player);
    expect(result).toMatchObject({ ok: true, code: expect.stringMatching(/^[2-9A-HJKMNP-Z]{6}$/) });
    const { code } = result as { code: string };

    const room = await getOpenRoom(code);
    expect(room).toMatchObject({ code, masterId: player, members: [{ userId: player, name: "player 1", isMaster: true }] });
    expect(await currentSeat(player)).toEqual({ roomId: room!.id, code });
  });

  test("a player with a seat can't create another room", async () => {
    const { code, master } = await newRoom();
    expect(await createRoom(master)).toEqual({ ok: false, error: "seated" });
    expect(await currentSeat(master)).toMatchObject({ code });
  });

  test("draws another code when the first one belongs to an open room", async () => {
    const { code: taken } = await newRoom();
    const [player] = await newPlayers(1);
    vi.mocked(generateRoomCode).mockReturnValueOnce(taken);

    const result = await createRoom(player);
    expect(result.ok && result.code).not.toBe(taken);
    expect((await getOpenRoom(taken))?.members).toHaveLength(1);
  });

  test("two creates at once by the same player give one room", async () => {
    const [player] = await newPlayers(1);
    const results = await Promise.all([createRoom(player), createRoom(player)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "seated" }]);
  });
});

describe("joinRoom", () => {
  test("takes a seat with a messy code, after the players already seated", async () => {
    const { code, master } = await newRoom();
    const [player] = await newPlayers(1);
    const messy = `${code.slice(0, 3).toLowerCase()} -${code.slice(3)}`;

    expect(await joinRoom(player, messy)).toMatchObject({ ok: true, code });
    expect((await getOpenRoom(code))!.members).toEqual([
      { userId: master, name: "player 1", isMaster: true, money: null, points: null, families: null, status: null },
      { userId: player, name: "player 1", isMaster: false, money: null, points: null, families: null, status: null },
    ]);
  });

  test("joining the room you sit in is a success", async () => {
    const { code, master } = await newRoom();
    expect(await joinRoom(master, code)).toMatchObject({ ok: true, code });
    expect(await openSeats(code)).toBe(1);
  });

  test("a code that matches no open room is not found", async () => {
    const [player] = await newPlayers(1);
    expect(await joinRoom(player, "ZZZZZ2")).toEqual({ ok: false, error: "not_found" });
    expect(await joinRoom(player, "not a code")).toEqual({ ok: false, error: "not_found" });
    expect(await currentSeat(player)).toBeNull();
  });

  test("a seventh player finds the room full", async () => {
    const { code } = await newRoom(6);
    const [seventh] = await newPlayers(1);
    expect(await joinRoom(seventh, code)).toEqual({ ok: false, error: "full" });
    expect(await openSeats(code)).toBe(6);
  });

  test("players racing for the last seat: exactly one gets it", async () => {
    const { code } = await newRoom(5);
    const racers = await newPlayers(5);

    const results = await Promise.all(racers.map((id) => joinRoom(id, code)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual(Array(4).fill({ ok: false, error: "full" }));
    expect(await openSeats(code)).toBe(6);
  });

  test("a player with a seat elsewhere is told they're seated", async () => {
    const { code: mine, master } = await newRoom();
    const { code: other } = await newRoom();
    expect(await joinRoom(master, other)).toEqual({ ok: false, error: "seated" });
    expect(await currentSeat(master)).toMatchObject({ code: mine });
  });

  test("one player racing into two rooms at once ends with one seat", async () => {
    const [{ code: a }, { code: b }] = await Promise.all([newRoom(), newRoom()]);
    const [player] = await newPlayers(1);

    const results = await Promise.all([joinRoom(player, a), joinRoom(player, b)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "seated" }]);
    expect((await openSeats(a)) + (await openSeats(b))).toBe(3);
  });
});

describe("leaveRoom", () => {
  test("frees the seat; the room stays open while others sit in it", async () => {
    const { code, master, others } = await newRoom(2);
    expect(await leaveRoom(others[0])).toMatchObject({ closed: false });
    expect(await currentSeat(others[0])).toBeNull();
    expect((await getOpenRoom(code))!.members.map((m) => m.userId)).toEqual([master]);
  });

  test("the last leave closes the room, and its code stops working", async () => {
    const { code, master } = await newRoom();
    const [player] = await newPlayers(1);

    expect(await leaveRoom(master)).toMatchObject({ closed: true });
    expect(await getOpenRoom(code)).toBeNull();
    expect(await joinRoom(player, code)).toEqual({ ok: false, error: "not_found" });
    const [row] = await db.select().from(rooms).where(eq(rooms.code, code));
    expect(row.closedAt).not.toBeNull(); // closed, not deleted
  });

  test("the room master leaving passes the role to the longest-seated player of the current stay", async () => {
    const { code, master, others } = await newRoom(4);
    // others[0] sat down first but leaves and comes back, so others[1] has now been seated longest.
    await leaveRoom(others[0]);
    await joinRoom(others[0], code);

    expect(await leaveRoom(master)).toMatchObject({ closed: false });
    const room = await getOpenRoom(code);
    expect(room!.masterId).toBe(others[1]);
    expect(room!.members.map((m) => [m.userId, m.isMaster])).toEqual([
      [others[1], true],
      [others[2], false],
      [others[0], false],
    ]);
  });

  test("another player leaving doesn't move the role", async () => {
    const { code, master, others } = await newRoom(3);
    await leaveRoom(others[0]);
    expect((await getOpenRoom(code))!.masterId).toBe(master);
  });

  test("a player without a seat has nothing to leave", async () => {
    const [player] = await newPlayers(1);
    expect(await leaveRoom(player)).toBeNull();
  });

  test("a player can leave and come back", async () => {
    const { code, others } = await newRoom(2);
    await leaveRoom(others[0]);
    expect(await joinRoom(others[0], code)).toMatchObject({ ok: true, code });
    expect(await openSeats(code)).toBe(2);
  });

  test("a join racing the last leave never seats anyone in a closed room", async () => {
    for (let i = 0; i < 5; i++) {
      const { code, master } = await newRoom();
      const [player] = await newPlayers(1);

      const [, joined] = await Promise.all([leaveRoom(master), joinRoom(player, code)]);
      const room = await getOpenRoom(code);
      if (joined.ok) expect(room?.members.map((m) => m.userId)).toEqual([player]);
      else expect([joined, room]).toEqual([{ ok: false, error: "not_found" }, null]);
    }
  });
});

describe("money, points, cards and status on the member list", () => {
  const moneyAndItems = async (code: string) =>
    (await getOpenRoom(code))!.members.map((m) => [m.userId, m.money, m.points, m.families, m.status]);
  /** Starts a game in the room and returns its id. */
  async function play(roomId: string, master: string) {
    expect(await startGame(master)).toMatchObject({ ok: true });
    const [game] = await db.select({ id: games.id }).from(games).where(and(eq(games.roomId, roomId), eq(games.status, "running")));
    return game.id;
  }
  const setMoney = (gameId: string, userId: string, money: number) =>
    db.update(gamePlayers).set({ money }).where(and(eq(gamePlayers.gameId, gameId), eq(gamePlayers.userId, userId)));

  test("with no game running, nobody has money, points, cards or a status", async () => {
    const { code, master, others } = await newRoom(2);
    expect(await moneyAndItems(code)).toEqual([
      [master, null, null, null, null],
      [others[0], null, null, null, null],
    ]);
  });

  test("during a game, each player's money and cards in it; a player who joined during it watches, with none", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const gameId = await play(roomId, master);
    const [late] = await newPlayers(1);
    await joinRoom(late, code);
    await setMoney(gameId, others[0], 123);
    expect(await moneyAndItems(code)).toEqual([
      [master, 800, 0, [], "playing"],
      [others[0], 123, 0, [], "playing"],
      [late, null, null, null, "watching"],
    ]);
  });

  test("points and cards per family count the player's purchases in this game only", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const gameId = await play(roomId, master);
    const other = await newRoom(2);
    const otherGameId = await play(other.roomId, other.master);
    const [first, second] = await db.select().from(items).orderBy(items.id).limit(2);
    await db.insert(sales).values([
      { id: crypto.randomUUID(), gameId, roomId, itemId: first.id, buyerId: others[0], markedId: master, price: 40 },
      { id: crypto.randomUUID(), gameId, roomId, itemId: second.id, buyerId: others[0], markedId: master, price: 40 },
      // Same buyer in another game: not counted here.
      { id: crypto.randomUUID(), gameId: otherGameId, roomId: other.roomId, itemId: first.id, buyerId: others[0], markedId: master, price: 40 },
    ]);
    const { points, families } = score([first, second]);
    expect(await moneyAndItems(code)).toEqual([
      [master, 800, 0, [], "playing"],
      [others[0], 800, points, families, "playing"],
    ]);
  });

  test("a player who leaves during a game and comes back has the same money and cards", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    const gameId = await play(roomId, master);
    await setMoney(gameId, others[0], 123);
    await leaveRoom(others[0]);
    expect(await joinRoom(others[0], code)).toMatchObject({ ok: true });
    expect((await moneyAndItems(code)).at(-1)).toEqual([others[0], 123, 0, [], "playing"]);
  });
});

describe("failed join limit", () => {
  test("after 10 failed codes in a minute, the 11th attempt is refused even for an open room", async () => {
    const { code } = await newRoom();
    const [player] = await newPlayers(1);

    for (let i = 0; i < 10; i++) expect(await joinRoom(player, "ZZZZZ2")).toEqual({ ok: false, error: "not_found" });
    expect(await joinRoom(player, code)).toEqual({ ok: false, error: "rate_limited" });
    expect(await currentSeat(player)).toBeNull();

    const ttl = await redis.ttl(`join-fails:${player}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  test("successful joins don't count", async () => {
    const { code } = await newRoom();
    const [player] = await newPlayers(1);

    for (let i = 0; i < 9; i++) await joinRoom(player, "ZZZZZ2");
    for (let i = 0; i < 3; i++) {
      expect(await joinRoom(player, code)).toMatchObject({ ok: true, code });
      await leaveRoom(player);
    }
    expect(await joinRoom(player, "ZZZZZ2")).toEqual({ ok: false, error: "not_found" });
    expect(await joinRoom(player, code)).toEqual({ ok: false, error: "rate_limited" });
  });
});
