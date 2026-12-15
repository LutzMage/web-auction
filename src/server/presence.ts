import type { Socket } from "socket.io";
import {
  AuctionBidPayload,
  CallMediaPayload,
  CallSignalPayload,
  ChatSendPayload,
  RoomEnterPayload,
  TargetPayload,
  type ClientToServerEvents,
  type EnterReply,
  type RoomPeople,
  type ServerToClientEvents,
} from "@/lib/events";
import { normalizeRoomCode } from "@/lib/room-code";
import { redis } from "@/lib/redis";
import { auctionState, cancelOffer, closeAuction, overdueAuctions, overdueBreaks, placeBid } from "./auction";
import { callOf, callTabRoom, clearCall, dropCallTab, enterCall, micOff, setMedia, signalRoute, takeCall } from "./call";
import { lastMessages, sendMessage } from "./chat";
import { logGameTotals, readChat, sayToRoom, warmUpReader, type Reader } from "./chat-offers";
import { gameState, nextTurn, startGame, startTurnAfterBreak } from "./game";
import { clearGrace, GRACE_KEY, GRACE_MS, startGrace } from "./grace";
import { roomChannel, type AppServer, type SocketData } from "./io";
import { banMember, muteMember, transferMaster, unbanMember, unmuteMember, type ModerationResult } from "./moderation";
import { mutesOf } from "./mute";
import { arrive, pendingSince } from "./offer-queue";
import { allSeats, bannedPlayers, currentSeat, leaveRoom, roomCodeStatus, seatedMembers } from "./rooms";

type AppSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const SWEEP_EVERY_MS = 5_000;
// Offers are refused by the end time, not by this sweep, so it only delays the "Sold" message and the next turn.
const GAME_SWEEP_EVERY_MS = 250;
const userChannel = (userId: string) => `user:${userId}`;

// The one place that builds members and bans, for both the room:enter snapshot and room:members.
// Online means at least one of the player's sockets is in the room's channel: the sockets are the truth.
async function roomPeople(io: AppServer, roomId: string): Promise<RoomPeople> {
  const [seated, sockets, bans] = await Promise.all([
    seatedMembers(roomId),
    io.in(roomChannel(roomId)).fetchSockets(),
    bannedPlayers(roomId),
  ]);
  const online = new Set(sockets.map((s) => s.data.user.id));
  const mutes = await mutesOf(roomId, seated.map((m) => m.userId));
  return {
    members: seated.map((m, i) => ({ ...m, online: online.has(m.userId), mutedUntil: mutes[i], call: callOf(roomId, m.userId) })),
    bans,
  };
}

async function isOnline(io: AppServer, roomId: string, userId: string) {
  return (await io.in(roomChannel(roomId)).fetchSockets()).some((s) => s.data.user.id === userId);
}

export async function broadcastMembers(io: AppServer, roomId: string): Promise<void> {
  io.to(roomChannel(roomId)).emit("room:members", await roomPeople(io, roomId));
}

// serverNow is stamped here, as the state is sent, so pages measure their clock against a fresh time.
async function broadcastAuction(io: AppServer, roomId: string, now = Date.now()): Promise<void> {
  io.to(roomChannel(roomId)).emit("auction:state", await auctionState(roomId, now));
}

/** A turn started or ended, or the game did: the room hears the game, the auction, and the new money and cards. */
async function broadcastPlay(io: AppServer, roomId: string) {
  const [game, auction, people] = await Promise.all([gameState(roomId), auctionState(roomId), roomPeople(io, roomId)]);
  const room = io.to(roomChannel(roomId));
  room.emit("game:state", game);
  room.emit("auction:state", auction);
  room.emit("room:members", people);
  if (game.status === "finished") logGameTotals(game.id).catch((err) => console.error("auction master: game totals failed", err));
  return { game, auction };
}

/** A turn started: the room hears the play, then, with the auction master on, the turn's line. */
async function turnStarted(io: AppServer, roomId: string, reader: Reader | null): Promise<void> {
  const { game, auction } = await broadcastPlay(io, roomId);
  if (!reader || game.status !== "running" || auction.status !== "running") return;
  const { item, marked } = auction;
  await sayToRoom(io, roomId, { kind: "turn", turn: game.turn, item: item.name, price: item.startingPrice, marked: marked.name });
}

/**
 * The socket's place in its room's arrival order (spec 005), taken before the handler's first await so the order
 * is the order events reached the server. Null outside a room: its event will be refused anyway.
 */
function arrival(socket: AppSocket, arrivedAt: number) {
  const channel = [...socket.rooms].find((r) => r.startsWith("room:"));
  if (!channel) return null;
  const roomId = channel.slice("room:".length);
  return { roomId, ticket: arrive(roomId, arrivedAt) };
}

/** Tells the room a seat freed, then takes that player's tabs out of the room. */
async function seatFreed(io: AppServer, userId: string, roomId: string): Promise<void> {
  // Their call ends with the seat: other pages close their connection, and their tabs' signals go nowhere.
  clearCall(userId);
  // Broadcast before taking their tabs out: this list without them is how their tabs learn the seat is
  // gone (a tab that entered just before the sweep holds a snapshot with itself in it; a banned tab too).
  // The whole play, members last: the leave or ban may have ended the game.
  await broadcastPlay(io, roomId);
  io.in(userChannel(userId)).socketsLeave(roomChannel(roomId));
}

/**
 * Attaches the room events. server.ts calls it after its auth middleware has set socket.data.user. `reader`: the
 * auction master's, or null when it's switched off (spec 005): then no message is read and offers don't queue.
 */
export function registerRoomHandlers(io: AppServer, reader: Reader | null = null): void {
  io.on("connection", (socket) => {
    const userId = socket.data.user.id;
    // Lets a leave or the sweep reach every tab of this player.
    socket.join(userChannel(userId));

    socket.on("room:enter", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = RoomEnterPayload.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "not_found" });
        ack(await enterRoom(io, socket, parsed.data));
      } catch (err) {
        console.error("room:enter failed", err);
      }
    });

    socket.on("chat:send", async (payload, ack) => {
      if (typeof ack !== "function") return;
      // With the auction master on, the message may be an offer: it takes its place in the arrival order now.
      const arrived = reader ? arrival(socket, Date.now()) : null;
      let reading = false;
      try {
        const parsed = ChatSendPayload.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "invalid" });
        const sent = await sendMessage(userId, parsed.data.body);
        if (!sent.ok) return ack(sent);
        // Everyone but this socket (the player's other tabs included): it gets the message in the ack, so
        // its pending copy never shows twice.
        socket.to(roomChannel(sent.roomId)).emit("chat:message", sent.message);
        ack({ ok: true, message: sent.message });
        // After the ack, on its own: the message shows at once, and readChat never throws.
        if (reader && arrived?.roomId === sent.roomId && sent.message.from === "player") {
          reading = true;
          void readChat(io, reader, arrived.ticket, sent.roomId, sent.message);
        }
      } catch (err) {
        console.error("chat:send failed", err);
      } finally {
        if (!reading) arrived?.ticket.drop();
      }
    });

    // The room master tools share one shape: { userId } in, a rule that checks everything from the
    // database, and on success the new member list for the whole room. A refusal reaches only the caller.
    const onTargetEvent = (
      event: "room:transfer" | "room:mute" | "room:unmute" | "room:ban" | "room:unban",
      rule: (callerId: string, targetId: string) => Promise<ModerationResult>,
      announce: (roomId: string, targetId: string) => Promise<void> = (roomId) => broadcastMembers(io, roomId),
    ) =>
      socket.on(event, async (payload, ack) => {
        if (typeof ack !== "function") return;
        try {
          const parsed = TargetPayload.safeParse(payload);
          if (!parsed.success) return ack({ ok: false, error: "invalid" });
          const result = await rule(userId, parsed.data.userId);
          if (!result.ok) return ack(result);
          await announce(result.roomId, parsed.data.userId);
          ack({ ok: true });
        } catch (err) {
          console.error(`${event} failed`, err);
        }
      });
    onTargetEvent("room:transfer", transferMaster);
    // muteMember is called with two arguments: the mute starts on the server's clock. The mic goes off before the
    // broadcast, so the mute's own room:members shows it.
    onTargetEvent("room:mute", muteMember, (roomId, targetId) => {
      micOff(roomId, targetId);
      return broadcastMembers(io, roomId);
    });
    onTargetEvent("room:unmute", unmuteMember);
    onTargetEvent("room:ban", banMember, (roomId, targetId) => seatFreed(io, targetId, roomId));
    onTargetEvent("room:unban", unbanMember);

    // Both on the server's clock. A refusal reaches only the caller.
    socket.on("game:start", async (ack) => {
      if (typeof ack !== "function") return;
      try {
        const started = await startGame(userId);
        if (!started.ok) return ack(started);
        if (reader) warmUpReader(reader);
        await turnStarted(io, started.roomId, reader);
        ack({ ok: true });
      } catch (err) {
        console.error("game:start failed", err);
      }
    });

    socket.on("game:next", async (ack) => {
      if (typeof ack !== "function") return;
      try {
        const next = await nextTurn(userId);
        if (!next.ok) return ack(next);
        await turnStarted(io, next.roomId, reader);
        ack({ ok: true });
      } catch (err) {
        console.error("game:next failed", err);
      }
    });

    // Mute doesn't apply: an offer isn't a chat message (spec 003).
    socket.on("auction:bid", async (payload, ack) => {
      if (typeof ack !== "function") return;
      // Timed here, when the offer reaches the server: its clock decides, never the page's. With the auction
      // master on, it also waits its turn behind messages that arrived earlier and are still being read.
      const arrivedAt = Date.now();
      const arrived = reader ? arrival(socket, arrivedAt) : null;
      try {
        const parsed = AuctionBidPayload.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "invalid" });
        // The broadcast is part of the turn, so the room sees offers in the order they applied.
        const offer = async () => {
          const bid = await placeBid(userId, parsed.data.amount, Date.now(), arrivedAt);
          if (bid.ok) await broadcastAuction(io, bid.roomId);
          return bid;
        };
        const bid = arrived ? await arrived.ticket.run(offer) : await offer();
        ack(bid.ok ? { ok: true } : bid);
      } catch (err) {
        console.error("auction:bid failed", err);
      } finally {
        arrived?.ticket.drop(); // no-op once it ran
      }
    });

    // Cancel last offer (spec 005). Not queued behind reads: its Lua step orders it against offers, and it undoes
    // what has applied, not what's still being read.
    socket.on("auction:cancel", async (ack) => {
      if (typeof ack !== "function") return;
      try {
        const cancel = await cancelOffer(userId);
        if (!cancel.ok) return ack(cancel);
        await broadcastAuction(io, cancel.roomId);
        if (reader) {
          await sayToRoom(io, cancel.roomId, { kind: "cancelled", ...cancel.cancelled, restored: cancel.restored });
        }
        ack({ ok: true });
      } catch (err) {
        console.error("auction:cancel failed", err);
      }
    });

    socket.on("call:media", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = CallMediaPayload.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "invalid" });
        const roomId = callTabRoom(userId, socket.id);
        if (!roomId) return ack({ ok: false, error: "not_call_tab" });
        if (parsed.data.mic) {
          // No race with a mute starting: a read before its SET stores this mic before the mute's announce turns
          // it off, since the mute commits its transaction after the SET (one more round trip) before announcing.
          const [mutedUntil] = await mutesOf(roomId, [userId]);
          if (mutedUntil) return ack({ ok: false, error: "muted", mutedUntil });
        }
        // Checked again: another tab may have taken the call during the read.
        if (!setMedia(userId, socket.id, parsed.data)) return ack({ ok: false, error: "not_call_tab" });
        await broadcastMembers(io, roomId);
        ack({ ok: true });
      } catch (err) {
        console.error("call:media failed", err);
      }
    });

    // "Use this tab". A socket outside its room (it never entered, or its seat freed) gets ok and changes nothing.
    socket.on("call:here", async (ack) => {
      if (typeof ack !== "function") return;
      try {
        const call = socket.data.call;
        // Checked and taken in one tick: a seat freeing takes the socket out of the room and frees its id.
        const taken = call && socket.rooms.has(roomChannel(call.roomId)) ? takeCall(call.roomId, userId, socket.id, call.callId) : null;
        if (!call || !taken) return ack({ ok: true });
        if (taken.moved) io.to(taken.moved).emit("call:moved");
        await broadcastMembers(io, call.roomId);
        ack({ ok: true });
      } catch (err) {
        console.error("call:here failed", err);
      }
    });

    // To one call tab only, and only between call tabs of one room. Anything else is dropped without a reply.
    socket.on("call:signal", (payload) => {
      const parsed = CallSignalPayload.safeParse(payload);
      if (!parsed.success) return;
      const route = signalRoute(userId, socket.id, parsed.data.to);
      if (!route) return;
      // Rebuilt from the parsed fields: `from` is the server's, and nothing else the page sent goes along.
      const signal =
        "description" in parsed.data
          ? { from: route.from, description: parsed.data.description }
          : { from: route.from, candidate: parsed.data.candidate };
      io.to(route.socketId).emit("call:signal", signal);
    });

    // Socket.IO empties socket.rooms before "disconnect", so note them while it's still disconnecting.
    let rooms: string[] = [];
    socket.on("disconnecting", () => {
      rooms = [...socket.rooms].filter((r) => r.startsWith("room:"));
    });
    socket.on("disconnect", () => {
      // Only if this socket was the call tab: a reconnect that took the call with a new socket keeps it.
      const callRoom = dropCallTab(userId, socket.id);
      for (const room of rooms) {
        const roomId = room.slice("room:".length);
        wentAway(io, roomId, userId, roomId === callRoom).catch((err) => console.error("disconnect failed", err));
      }
    });
  });
}

async function enterRoom(
  io: AppServer,
  socket: AppSocket,
  entry: { code: string; callId: string; fresh: boolean },
): Promise<EnterReply> {
  const userId = socket.data.user.id;
  const code = normalizeRoomCode(entry.code);
  const seat = await currentSeat(userId);
  if (seat?.code !== code) {
    const status = await roomCodeStatus(code);
    return { ok: false, error: status === "open" ? "no_seat" : status === "closed" ? "closed" : "not_found" };
  }

  // The tab closed while we read the database: joining now would leave a dead socket in the room, online forever.
  if (socket.disconnected) return { ok: false, error: "no_seat" };
  const channel = roomChannel(seat.roomId);
  // Join, then clear the deadline in the same tick: a disconnect after the join queues its ZADD behind
  // this ZREM in Redis, so a tab that closes right away still starts the grace.
  socket.join(channel);
  // Still the same tick as the disconnected check: a dead socket never takes the call. Before the read below, so
  // the snapshot and the room's room:members carry this tab's call.
  const moved = enterCall(io, seat.roomId, userId, socket.id, entry.callId, entry.fresh);
  await clearGrace(seat.roomId, userId);

  // Read after the join: a message, start or sale from here on is either in this read or broadcast to this socket.
  const [people, messages, auction, game] = await Promise.all([
    roomPeople(io, seat.roomId),
    lastMessages(seat.roomId),
    auctionState(seat.roomId),
    gameState(seat.roomId),
  ]);
  if (!people.members.some((m) => m.userId === userId)) {
    // The sweep (or a ban) freed the seat between our seat check and now.
    socket.leave(channel);
    dropCallTab(userId, socket.id); // its clearCall may have run before this tab took the call
    return { ok: false, error: "no_seat" };
  }
  socket.data.call = { roomId: seat.roomId, callId: entry.callId };
  // Unless a call:here gave the call back during the read.
  if (moved && callTabRoom(userId, socket.id)) io.to(moved).emit("call:moved");
  socket.to(channel).emit("room:members", people);
  return { ok: true, snapshot: { code: seat.code, ...people, messages, auction, game } };
}

async function wentAway(io: AppServer, roomId: string, userId: string, callEnded: boolean) {
  if (await isOnline(io, roomId, userId)) {
    // Another tab of theirs is still in the room. If the call tab went, the room still hears the call end.
    if (callEnded) await broadcastMembers(io, roomId);
    return;
  }
  await startGrace(roomId, userId);
  await broadcastMembers(io, roomId);
}

/** Frees a seat (see leaveRoom), takes the player's tabs out of the room, and tells the others. */
export async function freeSeat(
  io: AppServer,
  userId: string,
  roomId?: string,
): Promise<{ roomId: string; closed: boolean } | null> {
  const left = await leaveRoom(userId, roomId);
  if (!left) return null;
  await seatFreed(io, userId, left.roomId);
  return left;
}

/** Frees every seat whose grace deadline has passed. */
export async function sweepGrace(io: AppServer, now = Date.now()): Promise<void> {
  for (const entry of await redis.zrangebyscore(GRACE_KEY, "-inf", now)) {
    // Claim the entry: only the caller whose ZREM removed it acts. A reconnect that cleared it first
    // wins, and two sweeps never free the same seat twice.
    if ((await redis.zrem(GRACE_KEY, entry)) !== 1) continue;
    const [roomId, userId] = entry.split(":");
    try {
      // A tab entered after the deadline was set (a disconnect raced a reconnect): the player is back.
      if (await isOnline(io, roomId, userId)) continue;
      await freeSeat(io, userId, roomId);
    } catch (err) {
      await redis.zadd(GRACE_KEY, now, entry); // put it back, so the next sweep tries again
      console.error("grace sweep failed", entry, err);
    }
  }
}

/**
 * On server start, gives every seat a deadline unless it has one. A restart kills the process without
 * running disconnect handlers, so this is what frees the seats of players who never come back.
 */
export async function seedGrace(now = Date.now()): Promise<void> {
  const seats = await allSeats();
  if (seats.length === 0) return;
  // NX: a player who was already away before the restart keeps their deadline.
  await redis.zadd(GRACE_KEY, "NX", ...seats.flatMap((s) => [now + GRACE_MS, `${s.roomId}:${s.userId}`]));
}

export function startGraceSweep(io: AppServer): void {
  setInterval(() => sweepGrace(io).catch((err) => console.error("grace sweep failed", err)), SWEEP_EVERY_MS);
}

/**
 * Closes every auction whose countdown ended by `now`, then starts the next turn of every room whose break ended
 * by `now`, and tells each room. Stands in for a timer per auction and per break: nothing to re-arm on an offer
 * or a Next card, and after a restart the first pass catches up on whatever ended while the server was down.
 * `reader`: as for registerRoomHandlers; with it, turn and sale lines go to the chat.
 */
export async function sweepGames(io: AppServer, now = Date.now(), reader: Reader | null = null): Promise<void> {
  for (const roomId of await overdueAuctions(now)) {
    try {
      await sweepAuction(io, roomId, now, reader);
    } catch (err) {
      // The auction stays in Redis, so the next pass tries again.
      console.error("auction sweep failed", roomId, err);
    }
  }
  for (const roomId of await overdueBreaks(now)) {
    try {
      // Null: Next card claimed the break first. "none": the room closed, or a turn is already on.
      const outcome = await startTurnAfterBreak(roomId, now);
      if (outcome === "started") await turnStarted(io, roomId, reader);
      if (outcome === "finished") await broadcastPlay(io, roomId);
    } catch (err) {
      // startTurnAfterBreak gave the break back, so the next pass tries again.
      console.error("turn sweep failed", roomId, err);
    }
  }
}

// Each held room's pending arrival the room last heard about, so a hold is announced once, not every pass.
const announcedHolds = new Map<string, number>();

/**
 * Closes the room's auction if its countdown ended by `now`, unless something that arrived before the end is still
 * being read or waiting its turn (spec 005): then the sale waits, and the room hears that offers are being read.
 */
export async function sweepAuction(io: AppServer, roomId: string, now = Date.now(), reader: Reader | null = null): Promise<void> {
  const pending = pendingSince(roomId);
  const closed = await closeAuction(roomId, now, pending);
  if (closed === "held") {
    if (pending !== null && announcedHolds.get(roomId) !== pending) {
      announcedHolds.set(roomId, pending);
      await broadcastAuction(io, roomId, now);
    }
    return;
  }
  announcedHolds.delete(roomId);
  if (!closed) return;
  const { auction } = await broadcastPlay(io, roomId);
  // "sold" unless Next card started the next turn in between: then that turn's line follows instead.
  if (reader && auction.status === "sold") {
    await sayToRoom(io, roomId, { kind: "sold", item: auction.item.name, buyer: auction.buyer.name, price: auction.price });
  }
}

export function startGameSweep(io: AppServer, reader: Reader | null = null): void {
  // One pass at a time: with a slow database, passes every 250 ms would pile up claiming the same entries.
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    sweepGames(io, Date.now(), reader)
      .catch((err) => console.error("game sweep failed", err))
      .finally(() => (busy = false));
  }, GAME_SWEEP_EVERY_MS);
}
