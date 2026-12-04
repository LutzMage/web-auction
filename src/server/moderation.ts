import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { roomMembers, rooms } from "@/db/schema";
import type { ModerationError } from "@/lib/events";

export type ModerationResult = { ok: true; roomId: string } | { ok: false; error: ModerationError };

/** Hands the room master role to another player seated in the caller's room. `targetId` must come from TargetPayload. */
export function transferMaster(callerId: string, targetId: string): Promise<ModerationResult> {
  return db.transaction(async (tx): Promise<ModerationResult> => {
    // The caller's room, with the same row lock that join and leave take, so they and the tools run one at
    // a time per room. After a wait, FOR UPDATE returns the row as committed: master_id is the current one,
    // and a master who has just handed over the role (or left) is refused here.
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
    // us and then passes on the role we give them (see leaveRoom).
    const [target] = await tx
      .select({ userId: roomMembers.userId })
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, room.id), eq(roomMembers.userId, targetId), isNull(roomMembers.leftAt)));
    if (!target) return { ok: false, error: "no_target" };

    await tx.update(rooms).set({ masterId: targetId }).where(eq(rooms.id, room.id));
    return { ok: true, roomId: room.id };
  });
}
