import type { FamilyCards, GameResult } from "@/lib/events";

// "Sokrig 3 · Konigia 1", or "No cards". The server sorts the list: most cards first.
export const familiesText = (families: FamilyCards[]) =>
  families.length === 0 ? "No cards" : families.map((f) => `${f.family} ${f.count}`).join(" · ");

// Same, with each family's bonus, for the results: "Sokrig 3 (+50) · Konigia 1".
export const familiesWithBonus = (families: FamilyCards[]) =>
  families.length === 0 ? "No cards" : families.map((f) => `${f.family} ${f.count}${f.bonus > 0 ? ` (+${f.bonus})` : ""}`).join(" · ");

// "Ana", "Ana and Bruno", "Ana, Bruno and Cleo".
const names = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

// What a screen reader hears when a game ends. Several players can share first place.
export function gameOverLine(results: GameResult[]): string {
  const winners = results.filter((r) => r.place === 1);
  if (winners.length === 0) return "Game over";
  const points = winners[0].points;
  return winners.length === 1
    ? `Game over. ${winners[0].name} wins with ${points} points`
    : `Game over. ${names(winners.map((w) => w.name))} share first place with ${points} points`;
}
