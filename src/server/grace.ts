import { redis } from "@/lib/redis";

export const GRACE_MS = 2 * 60_000;
// A sorted set of "roomId:userId", scored by when that seat frees up (ms since the epoch). In Redis, not
// in memory, because the dev server restarts on every save and would lose its timers.
export const GRACE_KEY = "grace";

/** Holds the seat for 2 minutes from `now` (overwriting any earlier deadline). */
export async function startGrace(roomId: string, userId: string, now = Date.now()): Promise<void> {
  await redis.zadd(GRACE_KEY, now + GRACE_MS, `${roomId}:${userId}`);
}

export async function clearGrace(roomId: string, userId: string): Promise<void> {
  await redis.zrem(GRACE_KEY, `${roomId}:${userId}`);
}
