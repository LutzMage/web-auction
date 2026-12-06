import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { roomBans, roomMembers, rooms } from "@/db/schema";
import type { ModerationError } from "@/lib/events";
import { banFromGame } from "./game";
import { clearMute, startMute } from "./mute";
import { afterLeave, isBanned, leaveRoomIn, type Tx } from "./rooms";

export type ModerationResult = { ok: true; roomId: string } | { ok: false; error: ModerationError };
type TargetCheck = (roomId: string, userId: string, tx: Tx) => Promise<boolean>;

const seatedHere: TargetCheck = (roomId, userId, tx) =>
  tx
    .select({ userId: roomMembers.userId })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.userId, userId), isNull(roomMembers.leftAt)))
    .then((rows) => rows.length > 0);

/**
 * Runs a room master tool on another player in the caller's room: by default one seated there. `act` runs
 * while the room's row is locked, Redis writes included, so tools, joins and leaves in a room apply one at a time.
 */
function asMaster(
  callerId: string,
  targetId: string,
  act: (tx: Tx, roomId: string) => Promise<unknown>,
  isTarget: TargetCheck = seatedHere,
) {
  return db.transaction(async (tx): Promise<ModerationResult> => {
    // The caller's room, with the same row lock that join and leave take. After a wait, FOR UPDATE returns
    // the row as committed: master_id is the current one, and a master who has just handed over the role
    // (or left) is refused here.
    const [room] = await tx
      .select({ id: rooms.id, masterId: rooms.masterId })
      .from(roomMembers)
      .innerJoin(rooms, eq(rooms.id, roomMembers.roomId))
      .where(and(eq(roomMembers.userId, callerId), isNull(roomMembers.leftAt)))
      .for("update", { of: rooms });
    // Before anything about the target, so a non-master always gets not_master and learns nothing.
    if (room?.masterId !== callerId) return { ok: false, error: "not_master" };
    if (targetId === callerId) return { ok: false, error: "invalid" };

    // Read under the lock: a leave by the target either committed already (no seat here) or waits behind
    // us and then sees what we did (see leaveRoom).
    if (!(await isTarget(room.id, targetId, tx))) return { ok: false, error: "no_target" };

    await act(tx, room.id);
    return { ok: true, roomId: room.id };
  });
}

/** Hands the room master role to another player seated in the caller's room. `targetId` must come from TargetPayload. */
export function transferMaster(callerId: string, targetId: string): Promise<ModerationResult> {
  return asMaster(callerId, targetId, async (tx, roomId) => {
    await tx.update(rooms).set({ masterId: targetId }).where(eq(rooms.id, roomId));
    await clearMute(roomId, targetId); // a room master can't be muted
  });
}

/** Mutes another seated player for 5 minutes from `now`. Muting again starts a fresh 5 minutes. */
export function muteMember(callerId: string, targetId: string, now = Date.now()): Promise<ModerationResult> {
  // Under the lock, before the commit: written after it, a hand-over to the target could run in between
  // and its clearMute come first, leaving a muted room master.
  return asMaster(callerId, targetId, (_tx, roomId) => startMute(roomId, targetId, now));
}

export function unmuteMember(callerId: string, targetId: string): Promise<ModerationResult> {
  return asMaster(callerId, targetId, (_tx, roomId) => clearMute(roomId, targetId));
}

/**
 * Bans another seated player, online or away: writes the ban and frees their seat in one transaction.
 * The caller then tells the room and takes the player's tabs out of it, as after a Leave.
 */
export async function banMember(callerId: string, targetId: string): Promise<ModerationResult> {
  let left: Awaited<ReturnType<typeof leaveRoomIn>> = null;
  const banned = await asMaster(callerId, targetId, async (tx, roomId) => {
    await tx.insert(roomBans).values({ roomId, userId: targetId, bannedBy: callerId }).onConflictDoNothing();
    // Before the leave, so its end rule and the ranking already leave them out. Their cards stay sold.
    await banFromGame(tx, roomId, targetId);
    // Same transaction and lock as the ban: a join by the target sees either their seat (and changes
    // nothing) or, once this commits, the ban.
    left = await leaveRoomIn(tx, targetId, roomId);
  });
  if (left) await afterLeave(left, targetId); // as leaveRoom does, after the commit
  return banned;
}

/** Lifts a ban from this room. It only lets the player join again: no seat comes back. */
export function unbanMember(callerId: string, targetId: string): Promise<ModerationResult> {
  return asMaster(
    callerId,
    targetId,
    (tx, roomId) => tx.delete(roomBans).where(and(eq(roomBans.roomId, roomId), eq(roomBans.userId, targetId))),
    isBanned,
  );
}
