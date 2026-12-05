import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { io as connectClient, type Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { items, roomWallets, sales, users } from "@/db/schema";
import type {
  AuctionState,
  ChatMessage,
  ClientToServerEvents,
  EnterReply,
  Member,
  RoomPeople,
  ServerToClientEvents,
} from "@/lib/events";
import { redis } from "@/lib/redis";
import { AUCTION_ENDS_KEY, auctionKey } from "./auction";
import { sendMessage } from "./chat";
import { clearGrace, GRACE_KEY, GRACE_MS, startGrace } from "./grace";
import type { AppServer } from "./io";
import { muteMember } from "./moderation";
import { mutesOf, MUTE_MS } from "./mute";
import { freeSeat, registerRoomHandlers, seedGrace, sweepAuctions, sweepGrace } from "./presence";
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
  const reply = await client.emitWithAck("room:enter", { code });
  return { client, reply };
}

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
          { userId: master, name: "player", isMaster: true, online: true, mutedUntil: null, money: 500, items: 0 },
          { userId: others[0], name: "player", isMaster: false, online: false, mutedUntil: null, money: 500, items: 0 },
        ],
        bans: [],
        messages: [],
        auction: { status: "none" },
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

  test("the snapshot and room:members carry each member's money and items", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    await db.update(roomWallets).set({ money: 460 }).where(and(eq(roomWallets.roomId, roomId), eq(roomWallets.userId, others[0])));
    const [item] = await db.select({ id: items.id }).from(items).limit(1); // seeded by migration 0005
    await db.insert(sales).values({ id: crypto.randomUUID(), roomId, itemId: item.id, buyerId: others[0], markedId: master, price: 40 });
    const wallets = (members: Member[]) => members.map((m) => [m.userId, m.money, m.items]);
    const expected = [
      [master, 500, 0],
      [others[0], 460, 1],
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

    expect(await client.emitWithAck("room:enter", { code })).toEqual({ ok: false, error: "no_seat" });
    expect(await client.emitWithAck("room:enter", { code: "ZZZZZ2" })).toEqual({ ok: false, error: "not_found" });
    expect(await client.emitWithAck("room:enter", { code: 42 } as never)).toEqual({ ok: false, error: "not_found" });

    await leaveRoom(master);
    expect(await (await connect(master)).emitWithAck("room:enter", { code })).toEqual({ ok: false, error: "closed" });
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
    expect(await freeSeat(io, others[0])).toEqual({ roomId, closed: false });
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

      const [, reply] = await Promise.all([sweepGrace(io), client.emitWithAck("room:enter", { code }) as Promise<EnterReply>]);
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

    expect(await client.emitWithAck("room:enter", { code })).toEqual({ ok: false, error: "no_seat" });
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
      reply = await client.emitWithAck("room:enter", { code });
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
    expect(await bruno.emitWithAck("room:enter", { code })).toEqual({ ok: false, error: "no_seat" });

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

describe("auctions", () => {
  const nextAuction = (client: Client) => new Promise<AuctionState>((resolve) => client.once("auction:state", resolve));

  /** A room of 2 with both players' tabs in it, and each tab having seen the other arrive. */
  async function auctionRoom() {
    const { code, roomId, master, others } = await newRoom(2);
    const { client: hosty } = await enter(master, code);
    const { client: ana } = await enterSeenBy(hosty, others[0], code);
    return { code, roomId, master, ana: others[0], tabs: { hosty, ana } };
  }

  test("auction:start opens the auction for the whole room, and the snapshot carries it", async () => {
    const { code, master, tabs } = await auctionRoom();
    const before = Date.now();
    const states = [nextAuction(tabs.hosty), nextAuction(tabs.ana)];
    expect(await tabs.hosty.emitWithAck("auction:start")).toEqual({ ok: true });

    const [forHosty, forAna] = await Promise.all(states);
    expect(forAna).toEqual(forHosty);
    if (forHosty.status !== "running") throw new Error("not running");
    // No offer until someone makes one: the marked player's forced bid applies only at the end.
    expect(forHosty).toMatchObject({ offer: null, bidder: null });
    // 10 seconds from the start; serverNow is stamped when the state is sent, just after.
    expect(forHosty.serverNow).toBeGreaterThanOrEqual(before);
    expect(forHosty.endsAt - forHosty.serverNow).toBeGreaterThan(9_000);
    expect(forHosty.endsAt - forHosty.serverNow).toBeLessThanOrEqual(10_000);

    // A tab that enters now gets the same auction in its snapshot.
    const seen = nextMembers(tabs.ana);
    const { reply } = await enter(master, code);
    await seen;
    expect(reply.ok && reply.snapshot.auction).toMatchObject({
      status: "running",
      id: forHosty.id,
      offer: null,
      bidder: null,
      endsAt: forHosty.endsAt,
    });
  });

  test("a refused start answers only the caller", async () => {
    const { tabs } = await auctionRoom();
    let broadcast = false;
    tabs.hosty.once("auction:state", () => (broadcast = true));
    expect(await tabs.ana.emitWithAck("auction:start")).toEqual({ ok: false, error: "not_master" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broadcast).toBe(false);
  });

  test("an auction whose end passed while the server was down closes on the first sweep, and the room hears it", async () => {
    const { roomId, tabs } = await auctionRoom();
    const opened = nextAuction(tabs.ana);
    await tabs.hosty.emitWithAck("auction:start");
    const auction = await opened;
    if (auction.status !== "running") throw new Error("not running");

    // As if the server had been down past the end: only Redis kept the auction, with its end behind us.
    const ended = Date.now() - 1_000;
    await redis.hset(auctionKey(roomId), "endsAt", ended);
    await redis.zadd(AUCTION_ENDS_KEY, ended, roomId);

    const sold = [nextAuction(tabs.hosty), nextAuction(tabs.ana)];
    const members = nextMembers(tabs.ana);
    await sweepAuctions(io);
    for (const state of await Promise.all(sold)) {
      // No offer was made: the marked player's forced bid buys at the starting price.
      expect(state).toEqual({ status: "sold", id: auction.id, item: auction.item, buyer: auction.marked, price: auction.item.startingPrice });
    }
    const buyer = (await members).find((m) => m.userId === auction.marked.userId);
    expect(buyer).toMatchObject({ money: 500 - auction.item.startingPrice, items: 1 });
  });

  test("auction:bid refuses an amount that isn't a positive whole number", async () => {
    const { tabs } = await auctionRoom();
    for (const payload of [{ amount: 0 }, { amount: -5 }, { amount: 1.5 }, { amount: "100" }, {}, null]) {
      // Not the contract's payload type: this is what a hand-written client could send.
      expect(await tabs.ana.emitWithAck("auction:bid", payload as never)).toEqual({ ok: false, error: "invalid" });
    }
  });

  test("an accepted offer reaches the whole room; a refused one only the bidder", async () => {
    const { ana, tabs } = await auctionRoom();
    const opened = nextAuction(tabs.ana);
    await tabs.hosty.emitWithAck("auction:start");
    const auction = await opened;
    if (auction.status !== "running") throw new Error("not running");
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
