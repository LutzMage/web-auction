import type { Socket } from "socket.io";
import {
  ChatSendPayload,
  RoomEnterPayload,
  TargetPayload,
  type ClientToServerEvents,
  type EnterReply,
  type Member,
  type ServerToClientEvents,
} from "@/lib/events";
import { normalizeRoomCode } from "@/lib/room-code";
import { redis } from "@/lib/redis";
import { lastMessages, sendMessage } from "./chat";
import { clearGrace, GRACE_KEY, GRACE_MS, startGrace } from "./grace";
import type { AppServer, SocketData } from "./io";
import { muteMember, transferMaster, unmuteMember, type ModerationResult } from "./moderation";
import { mutesOf } from "./mute";
import { allSeats, currentSeat, leaveRoom, roomCodeStatus, seatedMembers } from "./rooms";

type AppSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const SWEEP_EVERY_MS = 5_000;
const roomChannel = (roomId: string) => `room:${roomId}`;
const userChannel = (userId: string) => `user:${userId}`;

// The one place that builds Member[], for both the room:enter snapshot and room:members.
// Online means at least one of the player's sockets is in the room's channel: the sockets are the truth.
async function membersWithPresence(io: AppServer, roomId: string): Promise<Member[]> {
  const [members, sockets] = await Promise.all([seatedMembers(roomId), io.in(roomChannel(roomId)).fetchSockets()]);
  const online = new Set(sockets.map((s) => s.data.user.id));
  const mutes = await mutesOf(roomId, members.map((m) => m.userId));
  return members.map((m, i) => ({ ...m, online: online.has(m.userId), mutedUntil: mutes[i] }));
}

async function isOnline(io: AppServer, roomId: string, userId: string) {
  return (await io.in(roomChannel(roomId)).fetchSockets()).some((s) => s.data.user.id === userId);
}

export async function broadcastMembers(io: AppServer, roomId: string): Promise<void> {
  io.to(roomChannel(roomId)).emit("room:members", { members: await membersWithPresence(io, roomId) });
}

/** Attaches the room events. server.ts calls it after its auth middleware has set socket.data.user. */
export function registerRoomHandlers(io: AppServer): void {
  io.on("connection", (socket) => {
    const userId = socket.data.user.id;
    // Lets a leave or the sweep reach every tab of this player.
    socket.join(userChannel(userId));

    socket.on("room:enter", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = RoomEnterPayload.safeParse(payload);
        ack(await enterRoom(io, socket, parsed.success ? parsed.data.code : ""));
      } catch (err) {
        console.error("room:enter failed", err);
      }
    });

    socket.on("chat:send", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = ChatSendPayload.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "invalid" });
        const sent = await sendMessage(userId, parsed.data.body);
        if (!sent.ok) return ack(sent);
        // Everyone but this socket (the player's other tabs included): it gets the message in the ack, so
        // its pending copy never shows twice.
        socket.to(roomChannel(sent.roomId)).emit("chat:message", sent.message);
        ack({ ok: true, message: sent.message });
      } catch (err) {
        console.error("chat:send failed", err);
      }
    });

    // The room master tools share one shape: { userId } in, a rule that checks everything from the
    // database, and on success the new member list for the whole room. A refusal reaches only the caller.
    const onTargetEvent = (
      event: "room:transfer" | "room:mute" | "room:unmute",
      rule: (callerId: string, targetId: string) => Promise<ModerationResult>,
    ) =>
      socket.on(event, async (payload, ack) => {
        if (typeof ack !== "function") return;
        try {
          const parsed = TargetPayload.safeParse(payload);
          if (!parsed.success) return ack({ ok: false, error: "invalid" });
          const result = await rule(userId, parsed.data.userId);
          if (!result.ok) return ack(result);
          await broadcastMembers(io, result.roomId);
          ack({ ok: true });
        } catch (err) {
          console.error(`${event} failed`, err);
        }
      });
    onTargetEvent("room:transfer", transferMaster);
    onTargetEvent("room:mute", muteMember); // called with two arguments: the mute starts on the server's clock
    onTargetEvent("room:unmute", unmuteMember);

    // Socket.IO empties socket.rooms before "disconnect", so note them while it's still disconnecting.
    let rooms: string[] = [];
    socket.on("disconnecting", () => {
      rooms = [...socket.rooms].filter((r) => r.startsWith("room:"));
    });
    socket.on("disconnect", () => {
      for (const room of rooms) {
        wentAway(io, room.slice("room:".length), userId).catch((err) => console.error("disconnect failed", err));
      }
    });
  });
}

async function enterRoom(io: AppServer, socket: AppSocket, input: string): Promise<EnterReply> {
  const userId = socket.data.user.id;
  const code = normalizeRoomCode(input);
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
  await clearGrace(seat.roomId, userId);

  // Read after the join: a message stored from here on is either in these 50 or broadcast to this socket.
  const [members, messages] = await Promise.all([membersWithPresence(io, seat.roomId), lastMessages(seat.roomId)]);
  if (!members.some((m) => m.userId === userId)) {
    // The sweep freed the seat (its deadline had passed) between our seat check and now.
    socket.leave(channel);
    return { ok: false, error: "no_seat" };
  }
  socket.to(channel).emit("room:members", { members });
  return { ok: true, snapshot: { code: seat.code, members, messages } };
}

async function wentAway(io: AppServer, roomId: string, userId: string) {
  if (await isOnline(io, roomId, userId)) return; // another tab of theirs is still in the room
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
  // Broadcast before taking their tabs out: a tab that entered just before the sweep freed the seat
  // holds a snapshot with itself in it, and this list without it is how it learns the seat is gone.
  await broadcastMembers(io, left.roomId);
  io.in(userChannel(userId)).socketsLeave(roomChannel(left.roomId));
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
