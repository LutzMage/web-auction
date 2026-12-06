import { describe, expect, test } from "vitest";
import { rank, score } from "./scoring";

const card = (family: string, points: number) => ({ family, points });

describe("score", () => {
  test("the spec's example: Sokrig A, A, B and Konigia S score 240 plus 50 for three Sokrig, 290", () => {
    expect(score([card("Sokrig", 60), card("Konigia", 80), card("Sokrig", 60), card("Sokrig", 40)])).toEqual({
      points: 290,
      families: [
        { family: "Sokrig", count: 3, bonus: 50 },
        { family: "Konigia", count: 1, bonus: 0 },
      ],
    });
  });

  test("every family bonus: none for 1 card, +20 for 2, +50 for 3, +100 for 4", () => {
    const of = (n: number) => score(Array.from({ length: n }, () => card("Wolf", 20)));
    expect(of(0)).toEqual({ points: 0, families: [] });
    expect(of(1)).toEqual({ points: 20, families: [{ family: "Wolf", count: 1, bonus: 0 }] });
    expect(of(2)).toEqual({ points: 40 + 20, families: [{ family: "Wolf", count: 2, bonus: 20 }] });
    expect(of(3)).toEqual({ points: 60 + 50, families: [{ family: "Wolf", count: 3, bonus: 50 }] });
    expect(of(4)).toEqual({ points: 80 + 100, families: [{ family: "Wolf", count: 4, bonus: 100 }] });
  });

  test("each family scores its own bonus, and families list most cards first, then by name", () => {
    expect(score([card("Wolf", 20), card("Bee", 40), card("Ant", 20), card("Bee", 80)])).toEqual({
      points: 160 + 20,
      families: [
        { family: "Bee", count: 2, bonus: 20 },
        { family: "Ant", count: 1, bonus: 0 },
        { family: "Wolf", count: 1, bonus: 0 },
      ],
    });
    expect(score([card("Ant", 20), card("Ant", 20), card("Bee", 40), card("Bee", 40)]).points).toEqual(120 + 20 + 20);
  });
});

describe("rank", () => {
  test("more points first; a tie on points goes to more money; a tie on both shares the place, and the next skips", () => {
    const players = [
      { id: "low", points: 60, money: 900 },
      { id: "tieA", points: 100, money: 300 },
      { id: "top", points: 290, money: 0 },
      { id: "tieB", points: 100, money: 300 },
      { id: "rich", points: 100, money: 500 },
    ];
    expect(rank(players).map((p) => [p.id, p.place])).toEqual([
      ["top", 1],
      ["rich", 2],
      ["tieA", 3],
      ["tieB", 3],
      ["low", 5],
    ]);
  });

  test("a full tie for first gives two winners", () => {
    expect(rank([{ points: 80, money: 10 }, { points: 80, money: 10 }]).map((p) => p.place)).toEqual([1, 1]);
  });
});
