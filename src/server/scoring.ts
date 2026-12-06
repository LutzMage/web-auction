// The game's scoring rules (spec 004, Points and The winner), as pure functions.
import type { FamilyCards } from "@/lib/events";

/** A player stops after this many cards: their collection is complete. */
export const CARDS_PER_PLAYER = 4;
// What owning several cards of one family adds, by how many. 1 card adds nothing.
const FAMILY_BONUS: Record<number, number> = { 2: 20, 3: 50, 4: 100 };

/** A player's points from their cards: each card's points (by rarity, items.points) plus every family's bonus. */
export function score(cards: { family: string; points: number }[]): { points: number; families: FamilyCards[] } {
  const counts = new Map<string, number>();
  for (const c of cards) counts.set(c.family, (counts.get(c.family) ?? 0) + 1);
  const families = [...counts]
    .map(([family, count]) => ({ family, count, bonus: FAMILY_BONUS[count] ?? 0 }))
    .sort((a, b) => b.count - a.count || a.family.localeCompare(b.family));
  const points = cards.reduce((sum, c) => sum + c.points, 0) + families.reduce((sum, f) => sum + f.bonus, 0);
  return { points, families };
}

/**
 * Best first: more points, then more money. Each player's place is 1 + how many rank strictly ahead, so players
 * tied on both share it and the next place skips (1, 1, 3). Ties keep their input order.
 */
export function rank<T extends { points: number; money: number }>(players: T[]): (T & { place: number })[] {
  const sorted = [...players].sort((a, b) => b.points - a.points || b.money - a.money);
  return sorted.map((p) => ({
    ...p,
    place: 1 + sorted.filter((o) => o.points > p.points || (o.points === p.points && o.money > p.money)).length,
  }));
}
