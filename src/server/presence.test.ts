import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { io as connectClient, type Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { gamePlayers, games, items, sales, users } from "@/db/schema";
import type {
  AuctionState,
  CallSignalIn,
  ChatMessage,
  ClientToServerEvents,
  EnterReply,
  GameState,
  Member,
  RoomPeople,
  ServerToClientEvents,
} from "@/lib/events";
import { redis } from "@/lib/redis";
import { AUCTION_ENDS_KEY, auctionKey, TURN_STARTS_KEY } from "./auction";
import { sendMessage } from "./chat";
import { startGame } from "./game";
import { clearGrace, GRACE_KEY, GRACE_MS, startGrace } from "./grace";
import type { AppServer } from "./io";
import { muteMember } from "./moderation";
import { mutesOf, MUTE_MS } from "./mute";
import { freeSeat, registerRoomHandlers, seedGrace, sweepGames, sweepGrace } from "./presence";
import { createRoom, currentSeat, getOpenRoom, isBanned, joinRoom, leaveRoom } from "./rooms";

// Wrapped so a test can run the sweep or a reconnect inside one of the race windows, deterministically.
vi.mock("./rooms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./rooms")>();
  return { ...actual, currentSeat: vi.fn(actual.currentSeat), leaveRoom: vi.fn(actual.leaveRoom) };
});
const actual = await vi.importActual<typeof import("./rooms")>("./rooms");

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

let io: AppServer;
let url: string;
const clients: Client[] = [];

beforeAll(async () => {
  const httpServer = createServer();
  io = new Server(httpServer);
  // Stands in for the Auth.js middleware in server.ts: each test client says which player it is.
  io.use((socket, next) => {
    socket.data.user = { id: socket.handshake.auth.userId, name: "player" };
    next();
  });
  registerRoomHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
});

afterAll(() => io.close());

async function newPlayers(count: number) {
  const rows = await db
    .insert(users)
    .values(Array.from({ length: count }, () => ({ name: "player" })))
    .returning({ id: users.id });
  return rows.map((r) => r.id);
}

/** A room with `seated` players: the master first, then the others in seat order. */
async function newRoom(seated = 1) {
  const [master, ...others] = await newPlayers(seated);
  const created = await createRoom(master);
  if (!created.ok) throw new Error("setup: createRoom failed");
  for (const id of others) await joinRoom(id, created.code);
  return { code: created.code, roomId: created.roomId, master, others };
}

async function connect(userId: string) {
  const client: Client = connectClient(url, { auth: { userId }, transports: ["websocket"], forceNew: true });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("connect_error", reject);
  });
  return client;
}

/** Connects a tab for the player and enters the room. */
async function enter(userId: string, code: string) {
  const client = await connect(userId);
  const reply = await client.emitWithAck("room:enter", entry(code));
  return { client, reply };
}

/** room:enter's payload from a tab that has just loaded. */
const entry = (code: string) => ({ code, callId: crypto.randomUUID(), fresh: true });

function nextPeople(client: Client) {
  return new Promise<RoomPeople>((resolve) => client.once("room:members", resolve));
}

function nextMembers(client: Client) {
  return nextPeople(client).then((people) => people.members);
}

/**
 * Enters and waits until `watcher` has seen the broadcast. The ack can arrive before the broadcast to
 * another socket, and a later nextMembers(watcher) would otherwise catch this stale update.
 */
async function enterSeenBy(watcher: Client, userId: string, code: string) {
  const seen = nextMembers(watcher);
  const entered = await enter(userId, code);
  await seen;
  return entered;
}

const presence = (members: Member[]) => members.map((m) => [m.userId, m.online]);
const deadline = (roomId: string, userId: string) => redis.zscore(GRACE_KEY, `${roomId}:${userId}`).then((s) => (s === null ? null : Number(s)));
const inSocketRoom = async (roomId: string) => (await io.in(`room:${roomId}`).fetchSockets()).map((s) => s.data.user.id);

/** Backdates a player's deadline, as if they had left more than 2 minutes ago. */
const expireGrace = (roomId: string, userId: string) => startGrace(roomId, userId, Date.now() - GRACE_MS - 1000);

function expectFreshDeadline(score: number | null, before: number) {
  expect(score).toBeGreaterThanOrEqual(before + GRACE_MS);
  expect(score).toBeLessThanOrEqual(Date.now() + GRACE_MS);
}

describe("room:enter", () => {
  test("replies with the snapshot, the player online, and clears their deadline", async () => {
    const before = Date.now();
    const { code, roomId, master, others } = await newRoom(2);
    expectFreshDeadline(await deadline(roomId, master), before); // a new seat starts with the grace
    expectFreshDeadline(await deadline(roomId, others[0]), before);

    const { reply } = await enter(master, code.toLowerCase());
    expect(reply).toEqual({
      ok: true,
      snapshot: {
        code,
        members: [
          // The entering tab holds the call, camera and mic off until the page reports them.
          { userId: master, name: "player", isMaster: true, online: true, mutedUntil: null, money: null, points: null, families: null, status: null, call: { id: expect.any(String), camera: false, mic: false } },
          { userId: others[0], name: "player", isMaster: false, online: false, mutedUntil: null, money: null, points: null, families: null, status: null, call: null },
        ],
        bans: [],
        messages: [],
        auction: { status: "none" },
        game: { status: "none" },
      },
    });
    expect(await deadline(roomId, master)).toBeNull();
  });

  test("tells the players already in the room, with both online", async () => {
    const { code, master, others } = await newRoom(2);
    const { client: first } = await enter(master, code);

    const update = nextMembers(first);
    await enter(others[0], code);
    expect(presence(await update)).toEqual([
      [master, true],
      [others[0], true],
    ]);
  });

  test("the snapshot and room:members carry each member's money and cards in the game", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    await startGame(master);
    const [game] = await db.select({ id: games.id }).from(games).where(eq(games.roomId, roomId));
    await db.update(gamePlayers).set({ money: 460 }).where(and(eq(gamePlayers.gameId, game.id), eq(gamePlayers.userId, others[0])));
    const [item] = await db.select().from(items).limit(1); // seeded by migration 0005
    await db
      .insert(sales)
      .values({ id: crypto.randomUUID(), gameId: game.id, roomId, itemId: item.id, buyerId: others[0], markedId: master, price: 40 });
    const wallets = (members: Member[]) => members.map((m) => [m.userId, m.money, m.points, m.families, m.status]);
    const expected = [
      [master, 800, 0, [], "playing"],
      [others[0], 460, item.points, [{ family: item.family, count: 1, bonus: 0 }], "playing"],
    ];

    const { client: first, reply } = await enter(master, code);
    expect(reply.ok && wallets(reply.snapshot.members)).toEqual(expected);
    const update = nextMembers(first);
    await enter(others[0], code);
    expect(wallets(await update)).toEqual(expected);
  });

  test("refuses a player without a seat, an unknown or bad code, and a closed room", async () => {
    const { code, roomId, master } = await newRoom();
    const [stranger] = await newPlayers(1);
    const client = await connect(stranger);

    expect(await client.emitWithAck("room:enter", entry(code))).toEqual({ ok: false, error: "no_seat" });
    expect(await client.emitWithAck("room:enter", entry("ZZZZZ2"))).toEqual({ ok: false, error: "not_found" });
    expect(await client.emitWithAck("room:enter", { code: 42 } as never)).toEqual({ ok: false, error: "not_found" });

    await leaveRoom(master);
    expect(await (await connect(master)).emitWithAck("room:enter", entry(code))).toEqual({ ok: false, error: "closed" });
    expect(await inSocketRoom(roomId)).toEqual([]);
  });
});

describe("chat", () => {
  test("a message sent by one tab reaches the others in the room, and only the ack reaches the sender", async () => {
    const { code, master, others } = await newRoom(2);
    const { client: sender } = await enter(master, code);
    const { client: reader } = await enterSeenBy(sender, others[0], code);
    const echoed = vi.fn();
    sender.on("chat:message", echoed);
    const received = new Promise<ChatMessage>((resolve) => reader.once("chat:message", resolve));

    const reply = await sender.emitWithAck("chat:send", { body: "  hello  " });
    expect(reply).toMatchObject({ ok: true, message: { userId: master, name: "player", body: "hello" } });
    expect(await received).toEqual(reply.ok && reply.message);
    // The server emits the broadcast before the ack, so the sender would already have it here.
    expect(echoed).not.toHaveBeenCalled();
  });

  test("refuses empty, spaces-only, over 500 characters and malformed bodies", async () => {
    const { code, master } = await newRoom();
    const { client } = await enter(master, code);
    const send = (body: unknown) => client.emitWithAck("chat:send", { body } as never);
    const invalid = { ok: false, error: "invalid" };

    expect(await send("")).toEqual(invalid);
    expect(await send(" \n\t ")).toEqual(invalid);
    expect(await send("a".repeat(501))).toEqual(invalid);
    expect(await send(42)).toEqual(invalid);
    expect(await send("nul\0byte")).toEqual(invalid);
    expect(await client.emitWithAck("chat:send", null as never)).toEqual(invalid);
    expect(await send("a".repeat(500))).toMatchObject({ ok: true, message: { body: "a".repeat(500) } });
    expect(await send(` ${"b".repeat(500)} `)).toMatchObject({ ok: true }); // the limit counts after trimming
  });

  test("refuses a player without a seat", async () => {
    const [stranger] = await newPlayers(1);
    expect(await (await connect(stranger)).emitWithAck("chat:send", { body: "hi" })).toEqual({ ok: false, error: "no_seat" });
  });

  test("after 55 messages, entering shows the last 50, oldest first", async () => {
    const { code, master } = await newRoom();
    const start = Date.now();
    // One a second on the rate limiter's clock, so it never refuses one.
    for (let i = 1; i <= 55; i++) expect((await sendMessage(master, `m${i}`, start + i * 1000)).ok).toBe(true);

    const { reply } = await enter(master, code);
    if (!reply.ok) throw new Error("enter failed");
    expect(reply.snapshot.messages.map((m) => m.body)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 6}`));
  });
});

describe("disconnecting", () => {
  test("closing the last tab shows the player away and starts their grace", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const { client: first } = await enter(master, code);
    const { client: second } = await enterSeenBy(first, others[0], code);

    const update = nextMembers(first);
    const before = Date.now();
    second.disconnect();
    expect(presence(await update)).toEqual([
      [master, true],
      [others[0], false],
    ]);
    expectFreshDeadline(await deadline(roomId, others[0]), before);
  });

  test("closing one of two tabs keeps the player online, with no deadline", async () => {
    const { code, roomId, master } = await newRoom();
    const { client: tab1 } = await enter(master, code);
    await enter(master, code);

    tab1.disconnect();
    await vi.waitFor(async () => expect(await inSocketRoom(roomId)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50)); // let the disconnect handler finish
    expect(await deadline(roomId, master)).toBeNull();
  });
});

describe("leaving", () => {
  test("takes the player's tabs out of the room and tells the others right away", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const { client: first } = await enter(master, code);
    await enterSeenBy(first, others[0], code);
    await enterSeenBy(first, others[0], code); // a second tab

    const update = nextMembers(first);
    expect(await freeSeat(io, others[0])).toEqual({ roomId, closed: false, ended: false });
    expect(presence(await update)).toEqual([[master, true]]);
    expect(await inSocketRoom(roomId)).toEqual([master]);
    expect(await deadline(roomId, others[0])).toBeNull();
  });
});

describe("the grace sweep", () => {
  test("frees a seat whose deadline passed and tells the room", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const { client } = await enter(master, code);
    await expireGrace(roomId, others[0]);

    const update = nextMembers(client);
    await sweepGrace(io);
    expect(presence(await update)).toEqual([[master, true]]);
    expect(await currentSeat(others[0])).toBeNull();
    expect(await deadline(roomId, others[0])).toBeNull();
  });

  test("closes a room whose last seat it frees", async () => {
    const { code, roomId, master } = await newRoom();
    await expireGrace(roomId, master);
    await sweepGrace(io);
    expect(await getOpenRoom(code)).toBeNull();
  });

  test("leaves seats alone until their deadline passes", async () => {
    const { roomId, master } = await newRoom();
    await sweepGrace(io);
    expect(await currentSeat(master)).toMatchObject({ roomId });
    expect(await deadline(roomId, master)).not.toBeNull();
  });

  test("keeps the seat of a player who is online, and drops the stale deadline", async () => {
    const { code, roomId, master } = await newRoom();
    await enter(master, code);
    await expireGrace(roomId, master);

    await sweepGrace(io);
    expect(await currentSeat(master)).toMatchObject({ roomId });
    expect(await deadline(roomId, master)).toBeNull();
  });

  test("doesn't free a seat in another room than the deadline's", async () => {
    const { roomId: oldRoom, master } = await newRoom();
    const { code: newCode, roomId: newRoomId } = await newRoom();
    await leaveRoom(master);
    await joinRoom(master, newCode);
    await expireGrace(oldRoom, master);

    await sweepGrace(io);
    expect(await currentSeat(master)).toMatchObject({ roomId: newRoomId });
  });

  test("a reconnect racing the sweep ends either seated and in the room, or neither", async () => {
    for (let i = 0; i < 10; i++) {
      const { code, roomId, master } = await newRoom();
      await expireGrace(roomId, master);
      const client = await connect(master);

      const [, reply] = await Promise.all([sweepGrace(io), client.emitWithAck("room:enter", entry(code)) as Promise<EnterReply>]);
      const seat = await currentSeat(master);
      expect(await inSocketRoom(roomId)).toEqual(seat ? [master] : []);
      expect(await deadline(roomId, master)).toBeNull();
      if (seat) expect(reply.ok).toBe(true);
    }
  });

  test("a sweep that frees the seat while the player is entering keeps them out of the room", async () => {
    const { code, roomId, master } = await newRoom();
    await expireGrace(roomId, master);
    const client = await connect(master);
    // room:enter has just seen the seat when the sweep frees it.
    vi.mocked(currentSeat).mockImplementationOnce(async (userId) => {
      const seat = await actual.currentSeat(userId);
      await sweepGrace(io);
      return seat;
    });

    expect(await client.emitWithAck("room:enter", entry(code))).toEqual({ ok: false, error: "no_seat" });
    expect(await inSocketRoom(roomId)).toEqual([]);
    expect(await currentSeat(master)).toBeNull();
  });

  test("a player entering just before the sweep frees their seat is told it's gone", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    await expireGrace(roomId, others[0]);
    const client = await connect(others[0]);
    // The sweep has found them offline when they enter, just before it frees the seat.
    let reply: EnterReply | undefined;
    vi.mocked(leaveRoom).mockImplementationOnce(async (userId, room) => {
      reply = await client.emitWithAck("room:enter", entry(code));
      return actual.leaveRoom(userId, room);
    });
    const update = nextMembers(client);

    await sweepGrace(io);
    expect(reply).toMatchObject({ ok: true }); // entered in time for a snapshot...
    expect(presence(await update)).toEqual([[master, false]]); // ...then learned the seat is gone
    expect(await currentSeat(others[0])).toBeNull();
    expect(await inSocketRoom(roomId)).toEqual([]);
  });
});

describe("seeding on server start", () => {
  test("gives open seats without a deadline a fresh one, and keeps the ones that exist", async () => {
    const { roomId: a, master: playerA } = await newRoom();
    const { roomId: b, master: playerB } = await newRoom();
    await clearGrace(a, playerA);
    await startGrace(b, playerB, 1000);

    const before = Date.now();
    await seedGrace();
    expectFreshDeadline(await deadline(a, playerA), before);
    expect(await deadline(b, playerB)).toBe(1000 + GRACE_MS);
    await clearGrace(b, playerB); // or a later sweep in this file would free it
  });
});

const masters = (members: Member[]) => members.filter((m) => m.isMaster).map((m) => m.userId);
const mutedUntilOf = (members: Member[], userId: string) => members.find((m) => m.userId === userId)!.mutedUntil;

describe("room:transfer", () => {
  test("the room master hands a muted player the role from their socket, and everyone sees them master and unmuted", async () => {
    const { code, master, others } = await newRoom(3);
    await muteMember(master, others[0]);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);
    const seen = [nextMembers(hosty), nextMembers(ana)];
    const { client: bruno } = await enter(others[1], code);
    await Promise.all(seen);

    const updates = [hosty, ana, bruno].map(nextMembers);
    expect(await hosty.emitWithAck("room:transfer", { userId: others[0] })).toEqual({ ok: true });
    for (const members of await Promise.all(updates)) {
      expect(masters(members)).toEqual([others[0]]);
      expect(mutedUntilOf(members, others[0])).toBeNull();
    }
  });

  test("a refused tool answers only the caller and changes nothing", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);
    const heard = vi.fn();
    hosty.on("room:members", heard);
    ana.on("room:members", heard);

    for (const event of ["room:transfer", "room:mute", "room:unmute", "room:ban", "room:unban"] as const) {
      // AC-10: a forged event from a player who isn't room master.
      expect(await ana.emitWithAck(event, { userId: master })).toEqual({ ok: false, error: "not_master" });
      expect(await hosty.emitWithAck(event, { userId: "not-a-uuid" })).toEqual({ ok: false, error: "invalid" });
      expect(await hosty.emitWithAck(event, null as never)).toEqual({ ok: false, error: "invalid" });
      expect(await hosty.emitWithAck(event, { userId: master })).toEqual({ ok: false, error: "invalid" });
    }
    expect(heard).not.toHaveBeenCalled();
    expect((await getOpenRoom(code))!.masterId).toBe(master);
    expect(await mutesOf(roomId, [master, others[0]])).toEqual([null, null]);
    expect((await getOpenRoom(code))!.members.map((m) => m.userId)).toEqual([master, others[0]]);
    expect(await isBanned(roomId, master)).toBe(false);
  });
});

describe("room:mute and room:unmute", () => {
  test("everyone sees the mute, the snapshot carries it, the player's messages are refused, and unmute ends it", async () => {
    const { code, master, others } = await newRoom(2);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);

    const before = Date.now();
    const updates = [hosty, ana].map(nextMembers);
    expect(await hosty.emitWithAck("room:mute", { userId: others[0] })).toEqual({ ok: true });
    const [seenByHosty, seenByAna] = await Promise.all(updates);
    expect(seenByHosty).toEqual(seenByAna);
    const until = mutedUntilOf(seenByAna, others[0])!;
    expect(Date.parse(until)).toBeGreaterThanOrEqual(before + MUTE_MS);
    expect(Date.parse(until)).toBeLessThanOrEqual(Date.now() + MUTE_MS);
    expect(mutedUntilOf(seenByAna, master)).toBeNull();

    expect(await ana.emitWithAck("chat:send", { body: "hi" })).toEqual({ ok: false, error: "muted", mutedUntil: until });
    const seen = [nextMembers(hosty), nextMembers(ana)];
    const { reply } = await enter(others[0], code); // a second tab
    await Promise.all(seen);
    expect(reply.ok && mutedUntilOf(reply.snapshot.members, others[0])).toBe(until);

    const cleared = nextMembers(hosty);
    expect(await hosty.emitWithAck("room:unmute", { userId: others[0] })).toEqual({ ok: true });
    expect((await cleared).map((m) => m.mutedUntil)).toEqual([null, null]);
    expect(await ana.emitWithAck("chat:send", { body: "hi" })).toMatchObject({ ok: true });
  });
});

describe("the room master's seat", () => {
  test("their grace running out passes the role to the longest-seated player, unmuted", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    await muteMember(master, others[0]);
    const { client } = await enter(others[1], code);
    await expireGrace(roomId, master);

    const update = nextMembers(client);
    await sweepGrace(io);
    const members = await update;
    expect(masters(members)).toEqual([others[0]]);
    expect(mutedUntilOf(members, others[0])).toBeNull();
    expect(await currentSeat(master)).toBeNull();
  });

  test("a room master who is away keeps the role, and still has it after coming back in time", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);

    const away = nextMembers(ana);
    hosty.disconnect();
    expect((await away).map((m) => [m.userId, m.isMaster, m.online])).toEqual([
      [master, true, false],
      [others[0], false, true],
    ]);

    const back = nextMembers(ana);
    await enter(master, code);
    expect(masters(await back)).toEqual([master]);
    await sweepGrace(io);
    expect(await deadline(roomId, master)).toBeNull();
    expect((await getOpenRoom(code))!.masterId).toBe(master);
  });
});

describe("room:ban and room:unban", () => {
  test("a ban reaches every tab, the banned player's included, then takes their tabs out of the room", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);
    const seen = [nextMembers(hosty), nextMembers(ana)];
    const { client: bruno } = await enter(others[1], code);
    await Promise.all(seen);

    const updates = [hosty, ana, bruno].map(nextPeople);
    expect(await hosty.emitWithAck("room:ban", { userId: others[1] })).toEqual({ ok: true });
    for (const people of await Promise.all(updates)) {
      expect(people.members.map((m) => m.userId)).toEqual([master, others[0]]);
      expect(people.bans).toEqual([{ userId: others[1], name: "player" }]);
    }
    expect((await inSocketRoom(roomId)).sort()).toEqual([master, others[0]].sort());
    expect(await deadline(roomId, others[1])).toBeNull();
    expect(await bruno.emitWithAck("room:enter", entry(code))).toEqual({ ok: false, error: "no_seat" });

    // The snapshot carries the same bans.
    const seenAgain = [nextMembers(hosty), nextMembers(ana)];
    const { reply } = await enter(others[0], code);
    await Promise.all(seenAgain);
    expect(reply.ok && reply.snapshot.bans).toEqual([{ userId: others[1], name: "player" }]);

    const cleared = nextPeople(hosty);
    expect(await hosty.emitWithAck("room:unban", { userId: others[1] })).toEqual({ ok: true });
    expect(await cleared).toMatchObject({ bans: [], members: [{ userId: master }, { userId: others[0] }] });
    expect(await joinRoom(others[1], code)).toMatchObject({ ok: true, code });
  });
});

describe("games", () => {
  const nextAuction = (client: Client) => new Promise<AuctionState>((resolve) => client.once("auction:state", resolve));
  const nextGame = (client: Client) => new Promise<GameState>((resolve) => client.once("game:state", resolve));
  // One whole broadcast of the game (game:state, auction:state, room:members, in that order). Awaiting all three
  // leaves none of it in flight to the tab, where a listener added next would catch a stale event.
  const nextPlay = (client: Client) => Promise.all([nextGame(client), nextAuction(client), nextMembers(client)]);

  /** A room of 2 with both players' tabs in it, and each tab having seen the other arrive. */
  async function gameRoom() {
    const { code, roomId, master, others } = await newRoom(2);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);
    return { code, roomId, master, ana: others[0], tabs: { hosty, ana } };
  }

  /** Starts a game from the room master's tab, and returns turn 1's auction once both tabs have the whole start. */
  async function started(tabs: { hosty: Client; ana: Client }) {
    const opened = [nextPlay(tabs.hosty), nextPlay(tabs.ana)];
    expect(await tabs.hosty.emitWithAck("game:start")).toEqual({ ok: true });
    const [, [, auction]] = await Promise.all(opened);
    if (auction.status !== "running") throw new Error("not running");
    return auction;
  }

  /** As if the server had been down past the turn's end: only Redis kept the auction, with its end behind us. */
  async function endTurnInThePast(roomId: string) {
    const ended = Date.now() - 1_000;
    await redis.hset(auctionKey(roomId), "endsAt", ended);
    await redis.zadd(AUCTION_ENDS_KEY, ended, roomId);
  }

  test("game:start starts turn 1 for the whole room, with $800 each, and the snapshot carries the game", async () => {
    const { code, master, ana, tabs } = await gameRoom();
    const before = Date.now();
    const gameStates = [nextGame(tabs.hosty), nextGame(tabs.ana)];
    const auctions = [nextAuction(tabs.hosty), nextAuction(tabs.ana)];
    const people = nextMembers(tabs.ana);
    expect(await tabs.hosty.emitWithAck("game:start")).toEqual({ ok: true });

    const [game] = await Promise.all(gameStates);
    expect(game).toMatchObject({ status: "running", turn: 1, cardsLeft: 34, breakEndsAt: null });
    const [auction, forAna] = await Promise.all(auctions);
    expect(forAna).toEqual(auction);
    if (auction.status !== "running") throw new Error("not running");
    expect(auction).toMatchObject({ offer: null, bidder: null });
    // 10 seconds from the start; serverNow is stamped when the state is sent, just after.
    expect(auction.serverNow).toBeGreaterThanOrEqual(before);
    expect(auction.endsAt - auction.serverNow).toBeGreaterThan(9_000);
    expect(auction.endsAt - auction.serverNow).toBeLessThanOrEqual(10_000);
    expect((await people).map((m) => [m.userId, m.money, m.points, m.families, m.status])).toEqual([
      [master, 800, 0, [], "playing"],
      [ana, 800, 0, [], "playing"],
    ]);

    // A tab that enters now gets the same game and auction in its snapshot.
    const seen = nextMembers(tabs.ana);
    const { reply } = await enter(master, code);
    await seen;
    expect(reply.ok && reply.snapshot.game).toMatchObject({ status: "running", id: game.status === "running" && game.id, turn: 1 });
    expect(reply.ok && reply.snapshot.auction).toMatchObject({ status: "running", id: auction.id, endsAt: auction.endsAt });
  });

  test("a refused game:start or game:next answers only the caller", async () => {
    const { tabs } = await gameRoom();
    let broadcast = false;
    tabs.hosty.once("game:state", () => (broadcast = true));
    expect(await tabs.ana.emitWithAck("game:start")).toEqual({ ok: false, error: "not_master" });
    expect(await tabs.ana.emitWithAck("game:next")).toEqual({ ok: false, error: "not_master" });
    expect(await tabs.hosty.emitWithAck("game:next")).toEqual({ ok: false, error: "no_break" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broadcast).toBe(false);
  });

  test("a turn whose end passed while the server was down closes on the first sweep, and the room hears the sale and the break", async () => {
    const { roomId, tabs } = await gameRoom();
    const auction = await started(tabs);
    await endTurnInThePast(roomId);

    const sold = [nextAuction(tabs.hosty), nextAuction(tabs.ana)];
    const brk = nextGame(tabs.ana);
    const members = nextMembers(tabs.ana);
    const before = Date.now();
    await sweepGames(io);
    for (const state of await Promise.all(sold)) {
      // No offer was made: the marked player's forced bid buys at the starting price.
      expect(state).toEqual({ status: "sold", id: auction.id, item: auction.item, buyer: auction.marked, price: auction.item.startingPrice });
    }
    const game = await brk;
    if (game.status !== "running" || game.breakEndsAt === null) throw new Error("no break");
    expect(game).toMatchObject({ turn: 1, cardsLeft: 33 });
    expect(game.breakEndsAt - before).toBeGreaterThanOrEqual(30_000);
    expect(game.breakEndsAt - Date.now()).toBeLessThanOrEqual(30_000);
    const buyer = (await members).find((m) => m.userId === auction.marked.userId);
    expect(buyer).toMatchObject({ money: 800 - auction.item.startingPrice, families: [{ family: auction.item.family, count: 1, bonus: 0 }] });
  });

  test("a break that ended while the server was down starts its turn on the first sweep", async () => {
    const { roomId, tabs } = await gameRoom();
    await started(tabs);
    await endTurnInThePast(roomId);
    const brk = [nextPlay(tabs.hosty), nextPlay(tabs.ana)];
    await sweepGames(io);
    await Promise.all(brk);

    await redis.zadd(TURN_STARTS_KEY, Date.now() - 1_000, roomId); // the break's end behind us too
    const turn2 = [nextGame(tabs.hosty), nextAuction(tabs.hosty)] as const;
    await sweepGames(io);
    const [game, auction] = await Promise.all(turn2);
    expect(game).toMatchObject({ status: "running", turn: 2, cardsLeft: 33, breakEndsAt: null });
    expect(auction).toMatchObject({ status: "running", offer: null });
    expect(await redis.zscore(TURN_STARTS_KEY, roomId)).toBeNull();
  });

  test("game:next starts the next turn for the whole room", async () => {
    const { roomId, tabs } = await gameRoom();
    await started(tabs);
    await endTurnInThePast(roomId);
    const brk = [nextPlay(tabs.hosty), nextPlay(tabs.ana)];
    await sweepGames(io);
    await Promise.all(brk);

    const turn2 = [nextGame(tabs.ana), nextAuction(tabs.ana)] as const;
    expect(await tabs.hosty.emitWithAck("game:next")).toEqual({ ok: true });
    const [game, auction] = await Promise.all(turn2);
    expect(game).toMatchObject({ status: "running", turn: 2, breakEndsAt: null });
    expect(auction).toMatchObject({ status: "running", offer: null });
  });

  test("the sale that ends the game sends the room its results, and a tab entering later gets them too", async () => {
    const { code, roomId, master, ana, tabs } = await gameRoom();
    const auction = await started(tabs);
    const [game] = await db.select({ id: games.id }).from(games).where(eq(games.roomId, roomId));
    // The player who isn't marked can't pay any card: after the forced sale, only one player can play.
    const other = auction.marked.userId === master ? ana : master;
    await db.update(gamePlayers).set({ money: 0 }).where(and(eq(gamePlayers.gameId, game.id), eq(gamePlayers.userId, other)));
    await endTurnInThePast(roomId);

    const ended = [nextPlay(tabs.hosty), nextPlay(tabs.ana)];
    await sweepGames(io);
    for (const [state, sold, members] of await Promise.all(ended)) {
      expect(state).toMatchObject({
        status: "finished",
        id: game.id,
        results: [
          { userId: auction.marked.userId, place: 1, money: 800 - auction.item.startingPrice, families: [{ family: auction.item.family, count: 1, bonus: 0 }] },
          { userId: other, place: 2, points: 0, money: 0, families: [] },
        ],
      });
      expect(sold).toMatchObject({ status: "sold", id: auction.id });
      expect(members.map((m) => m.status)).toEqual([null, null]); // no game runs
    }
    expect(await redis.zscore(TURN_STARTS_KEY, roomId)).toBeNull(); // no break after the last sale

    const seen = nextMembers(tabs.ana);
    const { reply } = await enter(master, code);
    await seen;
    expect(reply.ok && reply.snapshot.game).toMatchObject({ status: "finished", id: game.id, results: [{ place: 1 }, { place: 2 }] });
  });

  test("after a restart, a turn or a break that hasn't ended goes on: the first sweep leaves both alone", async () => {
    const { roomId, ana, tabs } = await gameRoom();
    const auction = await started(tabs);
    // Nothing lives in memory: a new process finds the same Redis and database, and its first pass runs now.
    await sweepGames(io);
    expect(await redis.hget(auctionKey(roomId), "id")).toBe(auction.id);
    const bid = [nextAuction(tabs.hosty), nextAuction(tabs.ana)];
    const amount = auction.item.startingPrice;
    const by = auction.marked.userId === ana ? tabs.ana : tabs.hosty;
    expect(await by.emitWithAck("auction:bid", { amount })).toEqual({ ok: true });
    await Promise.all(bid);

    await endTurnInThePast(roomId);
    const brk = [nextPlay(tabs.hosty), nextPlay(tabs.ana)];
    await sweepGames(io);
    await Promise.all(brk);
    const breakEnd = await redis.zscore(TURN_STARTS_KEY, roomId);
    expect(breakEnd).not.toBeNull();
    await sweepGames(io);
    expect(await redis.zscore(TURN_STARTS_KEY, roomId)).toBe(breakEnd);
    expect(await redis.exists(auctionKey(roomId))).toBe(0);
  });

  test("a seat freed by the grace sweep during a break ends the game, and the room hears game:state, auction:state and room:members", async () => {
    const { roomId, master, ana, tabs } = await gameRoom();
    await started(tabs);
    await endTurnInThePast(roomId);
    const brk = [nextPlay(tabs.hosty), nextPlay(tabs.ana)];
    await sweepGames(io);
    await Promise.all(brk);

    const away = nextMembers(tabs.hosty);
    tabs.ana.disconnect();
    await away;
    await expireGrace(roomId, ana);
    const order: string[] = [];
    for (const event of ["game:state", "auction:state", "room:members"] as const) tabs.hosty.once(event, () => order.push(event));
    const ended = nextPlay(tabs.hosty);
    await sweepGrace(io);
    const [game, sold, members] = await ended;

    expect(order).toEqual(["game:state", "auction:state", "room:members"]);
    expect(game).toMatchObject({ status: "finished" });
    // Ana left, but played: she's ranked.
    expect(game.status === "finished" && game.results.map((r) => r.userId).sort()).toEqual([master, ana].sort());
    expect(sold).toMatchObject({ status: "sold" });
    expect(members.map((m) => [m.userId, m.status])).toEqual([[master, null]]);
    expect(await redis.zscore(TURN_STARTS_KEY, roomId)).toBeNull();
  });

  test("auction:bid refuses an amount that isn't a positive whole number", async () => {
    const { tabs } = await gameRoom();
    for (const payload of [{ amount: 0 }, { amount: -5 }, { amount: 1.5 }, { amount: "100" }, {}, null]) {
      // Not the contract's payload type: this is what a hand-written client could send.
      expect(await tabs.ana.emitWithAck("auction:bid", payload as never)).toEqual({ ok: false, error: "invalid" });
    }
  });

  test("an accepted offer reaches the whole room; a refused one only the bidder", async () => {
    const { ana, tabs } = await gameRoom();
    const auction = await started(tabs);
    const price = auction.item.startingPrice;

    const states = [nextAuction(tabs.hosty), nextAuction(tabs.ana)];
    expect(await tabs.ana.emitWithAck("auction:bid", { amount: price })).toEqual({ ok: true });
    for (const state of await Promise.all(states)) {
      expect(state).toMatchObject({ status: "running", id: auction.id, offer: price, bidder: { userId: ana } });
    }

    let broadcast = false;
    tabs.hosty.once("auction:state", () => (broadcast = true));
    expect(await tabs.ana.emitWithAck("auction:bid", { amount: price + 1 })).toEqual({ ok: false, error: "highest" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broadcast).toBe(false);
  });
});

describe("the call", () => {
  /** A tab of the player entering the room with this callId. Returns it once `watcher` (if any) has seen the entry. */
  async function enterCall(userId: string, code: string, callId: string, fresh = true, watcher?: Client) {
    const seen = watcher && nextMembers(watcher);
    const client = await connect(userId);
    const reply = await client.emitWithAck("room:enter", { code, callId, fresh });
    await seen;
    return { client, reply };
  }
  const callIn = (members: Member[], userId: string) => members.find((m) => m.userId === userId)?.call;
  const id = () => crypto.randomUUID();
  /** Collects every call:signal the tab gets. */
  function signalsTo(client: Client) {
    const got: CallSignalIn[] = [];
    client.on("call:signal", (s) => got.push(s));
    return got;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  const offer = { type: "offer" as const, sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" };

  /** A room of 3 with each player's call tab in it, every tab having seen the others arrive. */
  async function callRoom() {
    const { code, roomId, master, others } = await newRoom(3);
    const [ana, bruno] = others;
    const ids = { hosty: id(), ana: id(), bruno: id() };
    const { client: hosty } = await enterCall(master, code, ids.hosty);
    const { client: anaTab } = await enterCall(ana, code, ids.ana, true, hosty);
    const { client: brunoTab } = await enterCall(bruno, code, ids.bruno, true, hosty);
    return { code, roomId, master, ana, bruno, ids, tabs: { hosty, ana: anaTab, bruno: brunoTab } };
  }

  test("a tab that enters holds its player's call, camera and mic off, in the snapshot and room:members", async () => {
    const { code, master, others } = await newRoom(2);
    const [hostyId, anaId] = [id(), id()];
    const { client: hosty, reply } = await enterCall(master, code, hostyId);
    expect(reply.ok && callIn(reply.snapshot.members, master)).toEqual({ id: hostyId, camera: false, mic: false });
    expect(reply.ok && callIn(reply.snapshot.members, others[0])).toBeNull(); // no tab of theirs yet

    const seen = nextMembers(hosty);
    await enterCall(others[0], code, anaId);
    expect(callIn(await seen, others[0])).toEqual({ id: anaId, camera: false, mic: false });
  });

  test("call:media stores the camera and mic and tells the room; invalid and not_call_tab are refused", async () => {
    const { code, master, ana, ids, tabs } = await callRoom();
    const seen = nextMembers(tabs.hosty);
    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: true });
    expect(callIn(await seen, ana)).toEqual({ id: ids.ana, camera: true, mic: false });

    for (const payload of [{ camera: "yes", mic: false }, { camera: true }, {}, null]) {
      expect(await tabs.ana.emitWithAck("call:media", payload as never)).toEqual({ ok: false, error: "invalid" });
    }
    // A second tab of the room master, not fresh: the first still holds the call. Its snapshot shows Ana's camera.
    const { client: second, reply } = await enterCall(master, code, id(), false, tabs.ana);
    expect(reply.ok && callIn(reply.snapshot.members, ana)).toEqual({ id: ids.ana, camera: true, mic: false });
    expect(reply.ok && callIn(reply.snapshot.members, master)).toMatchObject({ id: ids.hosty });
    expect(await second.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: false, error: "not_call_tab" });
    const [stranger] = await newPlayers(1);
    expect(await (await connect(stranger)).emitWithAck("call:media", { camera: false, mic: false })).toEqual({ ok: false, error: "not_call_tab" });
  });

  test("a reconnect with the same callId keeps the call, before or after the server sees the old socket go", async () => {
    const { code, master, ana, ids, tabs } = await callRoom();
    // Before: the old socket is still connected when the new one enters. It's the same tab: no call:moved.
    let moved = false;
    tabs.ana.on("call:moved", () => (moved = true));
    const { client: again } = await enterCall(ana, code, ids.ana, false, tabs.hosty);
    const seen = nextMembers(tabs.hosty);
    expect(await again.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: true });
    await seen;
    expect(await tabs.ana.emitWithAck("call:media", { camera: false, mic: false })).toEqual({ ok: false, error: "not_call_tab" });
    tabs.ana.disconnect(); // the old socket's disconnect, seen late, leaves the call alone
    await settle();
    const still = nextMembers(tabs.hosty);
    expect(await again.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: true });
    expect(callIn(await still, ana)).toEqual({ id: ids.ana, camera: true, mic: false });
    expect(moved).toBe(false);

    // After: the call tab's socket goes, and the room hears its call end. The same tab comes back and takes it again.
    const ended = nextMembers(tabs.hosty);
    again.disconnect();
    expect(callIn(await ended, ana)).toBeNull();
    const { reply } = await enterCall(ana, code, ids.ana, false, tabs.hosty);
    expect(reply.ok && callIn(reply.snapshot.members, ana)).toEqual({ id: ids.ana, camera: false, mic: false });
    expect(reply.ok && callIn(reply.snapshot.members, master)).toMatchObject({ id: ids.hosty });
  });

  test("a fresh tab takes the call; a tab that isn't fresh only takes it once the holder's socket is gone", async () => {
    const { code, ana, tabs } = await callRoom();
    const [second, third] = [id(), id()];
    const { client: secondTab } = await enterCall(ana, code, second, true, tabs.hosty);
    const seen = nextMembers(tabs.hosty);
    expect(await secondTab.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: true });
    await seen;
    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: false, error: "not_call_tab" });

    const { client: thirdTab } = await enterCall(ana, code, third, false, tabs.hosty);
    expect(await thirdTab.emitWithAck("call:media", { camera: false, mic: true })).toEqual({ ok: false, error: "not_call_tab" });
    const ended = nextMembers(tabs.hosty);
    secondTab.disconnect();
    expect(callIn(await ended, ana)).toBeNull();
    const { reply } = await enterCall(ana, code, third, false, tabs.hosty); // its reconnect
    expect(reply.ok && callIn(reply.snapshot.members, ana)).toMatchObject({ id: third });
  });

  test("an id another player holds gets no call", async () => {
    const { code, master, ana, bruno, ids, tabs } = await callRoom();
    const { client: thief, reply } = await enterCall(bruno, code, ids.ana, true, tabs.hosty);
    expect(reply.ok && reply.snapshot.members.map((m) => [m.userId, m.call?.id ?? null])).toEqual([
      [master, ids.hosty],
      [ana, ids.ana],
      [bruno, ids.bruno], // still Bruno's first tab
    ]);
    expect(await thief.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: false, error: "not_call_tab" });
    // Signals to that id still reach Ana's tab.
    const toAna = signalsTo(tabs.ana);
    tabs.hosty.emit("call:signal", { to: ids.ana, description: offer });
    await settle();
    expect(toAna).toEqual([{ from: ids.hosty, description: offer }]);
  });

  test("a signal reaches only the call tab it's for, with from set by the server and nothing else carried", async () => {
    const { ids, tabs } = await callRoom();
    const [toHosty, toBruno] = [signalsTo(tabs.hosty), signalsTo(tabs.bruno)];
    const candidate = { candidate: "candidate:1 1 udp 2122260223 192.168.1.2 54400 typ host", sdpMid: "0", sdpMLineIndex: 0 };
    tabs.ana.emit("call:signal", { to: ids.hosty, description: offer, from: ids.bruno, extra: "x" } as never);
    tabs.ana.emit("call:signal", { to: ids.hosty, candidate });
    await settle();
    expect(toHosty).toEqual([
      { from: ids.ana, description: offer },
      { from: ids.ana, candidate },
    ]);
    expect(toBruno).toEqual([]);
  });

  test("signals are dropped: malformed, oversized, to an unknown id, to another room, to itself, or not from a call tab", async () => {
    const { code, master, ids, tabs } = await callRoom();
    const elsewhere = await newRoom(1);
    const farId = id();
    const { client: farTab } = await enterCall(elsewhere.master, elsewhere.code, farId);
    const { client: notCallTab } = await enterCall(master, code, id(), false, tabs.ana);
    const [stranger] = await newPlayers(1);
    const strangerTab = await connect(stranger);
    const [toHosty, toFar] = [signalsTo(tabs.hosty), signalsTo(farTab)];

    const bad: [Client, unknown][] = [
      [tabs.ana, null],
      [tabs.ana, { to: ids.hosty }],
      [tabs.ana, { to: "not-a-uuid", description: offer }],
      [tabs.ana, { to: ids.hosty, description: { type: "bogus", sdp: "" } }],
      [tabs.ana, { to: ids.hosty, description: { type: "offer", sdp: "x".repeat(20_001) } }],
      [tabs.ana, { to: ids.hosty, candidate: { candidate: "x".repeat(1_001) } }],
      [tabs.ana, { to: id(), description: offer }], // nobody's
      [tabs.ana, { to: farId, description: offer }], // another room's call tab
      [farTab, { to: ids.hosty, description: offer }],
      [tabs.hosty, { to: ids.hosty, description: offer }], // itself
      [notCallTab, { to: ids.hosty, description: offer }],
      [strangerTab, { to: ids.hosty, description: offer }],
    ];
    for (const [tab, payload] of bad) tab.emit("call:signal", payload as never);
    // The limits themselves pass.
    const atLimit = { to: ids.hosty, description: { type: "answer" as const, sdp: "x".repeat(20_000) } };
    tabs.ana.emit("call:signal", atLimit);
    await settle();
    expect(toHosty).toEqual([{ from: ids.ana, description: atLimit.description }]);
    expect(toFar).toEqual([]);
  });

  test("a leave, a ban or the call tab's disconnect ends the player's call", async () => {
    const { code, master, ana, bruno, ids, tabs } = await callRoom();

    // A disconnect while another tab keeps the player online: the room still hears the call end.
    await enterCall(bruno, code, id(), false, tabs.hosty);
    const ended = nextMembers(tabs.hosty);
    tabs.bruno.disconnect();
    expect((await ended).find((m) => m.userId === bruno)).toMatchObject({ online: true, call: null });

    // A leave: back by code, with no tab in the room yet, they have no call. Their old tab's signals go nowhere.
    const toHosty = signalsTo(tabs.hosty);
    const left = nextMembers(tabs.hosty);
    await freeSeat(io, ana);
    await left;
    expect(await joinRoom(ana, code)).toMatchObject({ ok: true });
    const { reply } = await enterCall(master, code, id(), false, tabs.hosty);
    expect(reply.ok && callIn(reply.snapshot.members, ana)).toBeNull();
    tabs.ana.emit("call:signal", { to: ids.hosty, description: offer });

    // A ban, the same way.
    const { client: anaAgain } = await enterCall(ana, code, ids.ana, false, tabs.hosty);
    const banned = nextMembers(tabs.hosty);
    expect(await tabs.hosty.emitWithAck("room:ban", { userId: ana })).toEqual({ ok: true });
    await banned;
    anaAgain.emit("call:signal", { to: ids.hosty, description: offer });
    expect(await tabs.hosty.emitWithAck("room:unban", { userId: ana })).toEqual({ ok: true });
    expect(await joinRoom(ana, code)).toMatchObject({ ok: true });
    const { reply: after } = await enterCall(master, code, id(), false, tabs.hosty);
    expect(after.ok && callIn(after.snapshot.members, ana)).toBeNull();
    await settle();
    expect(toHosty).toEqual([]);
  });

  const nextMoved = (client: Client) => new Promise<void>((resolve) => client.once("call:moved", () => resolve()));

  test("a second fresh tab takes the call, and the tab that held it gets call:moved", async () => {
    const { code, ana, tabs } = await callRoom();
    const newer = id();
    const moved = nextMoved(tabs.ana);
    const { client: newTab } = await enterCall(ana, code, newer, true, tabs.hosty);
    await moved;
    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: false, error: "not_call_tab" });
    expect(await newTab.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: true });
  });

  test("call:here moves the call back, camera and mic off, and the tab that held it gets call:moved", async () => {
    const { code, ana, ids, tabs } = await callRoom();
    const { client: newTab } = await enterCall(ana, code, id(), true, tabs.hosty);
    const seen = nextMembers(tabs.hosty);
    expect(await newTab.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: true });
    await seen;

    const moved = nextMoved(newTab);
    const back = nextMembers(tabs.hosty);
    expect(await tabs.ana.emitWithAck("call:here")).toEqual({ ok: true });
    await moved;
    expect(callIn(await back, ana)).toEqual({ id: ids.ana, camera: false, mic: false });
    expect(await tabs.ana.emitWithAck("call:media", { camera: false, mic: true })).toEqual({ ok: true });
    expect(await newTab.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: false, error: "not_call_tab" });
  });

  test("call:here from a socket that never entered, or whose seat has gone, answers ok and changes nothing", async () => {
    const { code, master, ana, tabs } = await callRoom();
    const [stranger] = await newPlayers(1);
    let broadcast = false;
    const strangerTab = await connect(stranger);
    expect(await strangerTab.emitWithAck("call:here")).toEqual({ ok: true });

    const left = nextMembers(tabs.hosty);
    await freeSeat(io, ana);
    await left;
    tabs.hosty.once("room:members", () => (broadcast = true));
    expect(await tabs.ana.emitWithAck("call:here")).toEqual({ ok: true });
    await settle();
    expect(broadcast).toBe(false);
    expect(await joinRoom(ana, code)).toMatchObject({ ok: true });
    const { reply } = await enterCall(master, code, id(), false, tabs.hosty);
    expect(reply.ok && callIn(reply.snapshot.members, ana)).toBeNull();
  });

  test("during a mute, call:media with the mic on is refused with mutedUntil and changes nothing; the camera still turns on", async () => {
    const { code, master, ana, ids, tabs } = await callRoom();
    const muted = nextMembers(tabs.hosty);
    expect(await tabs.hosty.emitWithAck("room:mute", { userId: ana })).toEqual({ ok: true });
    const mutedUntil = (await muted).find((m) => m.userId === ana)!.mutedUntil!;

    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: false, error: "muted", mutedUntil });
    const { reply } = await enterCall(master, code, id(), false, tabs.hosty);
    expect(reply.ok && callIn(reply.snapshot.members, ana)).toEqual({ id: ids.ana, camera: false, mic: false });
    const seen = nextMembers(tabs.hosty);
    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: false })).toEqual({ ok: true });
    expect(callIn(await seen, ana)).toEqual({ id: ids.ana, camera: true, mic: false });
  });

  test("a mute turns the player's mic off in its own room:members, leaves the camera, and the mic stays off after the unmute", async () => {
    const { ana, ids, tabs } = await callRoom();
    const on = nextMembers(tabs.hosty);
    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: true });
    await on;

    const muted = nextMembers(tabs.hosty);
    expect(await tabs.hosty.emitWithAck("room:mute", { userId: ana })).toEqual({ ok: true });
    expect((await muted).find((m) => m.userId === ana)).toMatchObject({
      mutedUntil: expect.any(String),
      call: { id: ids.ana, camera: true, mic: false },
    });

    const unmuted = nextMembers(tabs.hosty);
    expect(await tabs.hosty.emitWithAck("room:unmute", { userId: ana })).toEqual({ ok: true });
    expect((await unmuted).find((m) => m.userId === ana)).toMatchObject({ mutedUntil: null, call: { camera: true, mic: false } });
    expect(await tabs.ana.emitWithAck("call:media", { camera: true, mic: true })).toEqual({ ok: true });
  });
});
