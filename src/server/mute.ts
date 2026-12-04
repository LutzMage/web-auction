import { redis } from "@/lib/redis";

export const MUTE_MS = 5 * 60_000;
// The value is when the mute ends (ms since the epoch). In Redis like the grace deadlines: it outlives a
// dev server restart, and the key expiring ends the mute without anyone doing anything.
const muteKey = (roomId: string, userId: string) => `mute:${roomId}:${userId}`;

/** Mutes the player in this room for 5 minutes from `now`, replacing any earlier mute. */
export async function startMute(roomId: string, userId: string, now = Date.now()): Promise<void> {
  await redis.set(muteKey(roomId, userId), now + MUTE_MS, "PX", MUTE_MS);
}

export async function clearMute(roomId: string, userId: string): Promise<void> {
  await redis.del(muteKey(roomId, userId));
}

/**
 * When each player's mute in this room ends (ISO 8601), or null, in one MGET. An end at or before `now`
 * is over even if the key hasn't expired yet: the clock passed in decides, not Redis.
 */
export async function mutesOf(roomId: string, userIds: string[], now = Date.now()): Promise<(string | null)[]> {
  if (userIds.length === 0) return []; // MGET with no keys is an error
  const ends = await redis.mget(userIds.map((id) => muteKey(roomId, id)));
  return ends.map((end) => (end !== null && Number(end) > now ? new Date(Number(end)).toISOString() : null));
}
