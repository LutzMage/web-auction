import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { roomMembers, rooms } from "@/db/schema";
import type { ModerationError } from "@/lib/events";
import { clearMute, startMute } from "./mute";

export type ModerationResult = { ok: true; roomId: string } | { ok: false; error: ModerationError };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs a room master tool on another player seated in the caller's room. `act` runs while the room's row
 * is locked, Redis writes included, so tools, joins and leaves in a room apply one at a time.
 */
function asMaster(callerId: string, targetId: string, act: (tx: Tx, roomId: string) => Promise<unknown>) {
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
    const [target] = await tx
      .select({ userId: roomMembers.userId })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.userId, targetId), isNull(roomMembers.leftAt)));
    if (!target) return { ok: false, error: "no_target" };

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
