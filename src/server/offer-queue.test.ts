import { expect, test } from "vitest";
import { arrive, pendingSince } from "./offer-queue";

const room = () => crypto.randomUUID();
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

test("entries apply in arrival order, however their own work finishes", async () => {
  const roomId = room();
  const applied: string[] = [];
  const first = arrive(roomId, 100);
  const second = arrive(roomId, 200);
  // The second is ready first: it still waits for the first.
  const b = second.run(async () => applied.push("second"));
  await later();
  expect(applied).toEqual([]);
  await first.run(async () => applied.push("first"));
  await b;
  expect(applied).toEqual(["first", "second"]);
});

test("pendingSince is the oldest arrival not yet applied or dropped, per room", async () => {
  const roomId = room();
  expect(pendingSince(roomId)).toBeNull();
  const first = arrive(roomId, 100);
  const second = arrive(roomId, 200);
  arrive(room(), 50); // another room's
  expect(pendingSince(roomId)).toBe(100);
  // A dropped entry stops holding at once, even while an earlier one is pending.
  second.drop();
  expect(pendingSince(roomId)).toBe(100);
  const third = arrive(roomId, 300);
  await first.run(async () => expect(pendingSince(roomId)).toBe(100)); // still pending while it applies
  expect(pendingSince(roomId)).toBe(300);
  await third.run(async () => undefined);
  expect(pendingSince(roomId)).toBeNull();
});

test("a dropped entry lets the ones behind it go, but only after the ones before it", async () => {
  const roomId = room();
  const applied: string[] = [];
  const first = arrive(roomId, 100);
  const second = arrive(roomId, 200);
  const third = arrive(roomId, 300);
  second.drop();
  const c = third.run(async () => applied.push("third"));
  await later();
  expect(applied).toEqual([]);
  await first.run(async () => applied.push("first"));
  await c;
  expect(applied).toEqual(["first", "third"]);
});

test("a failing apply still frees its place, and a second drop or run of a done entry changes nothing", async () => {
  const roomId = room();
  const first = arrive(roomId, 100);
  const second = arrive(roomId, 200);
  await expect(first.run(async () => Promise.reject(new Error("db down")))).rejects.toThrow("db down");
  first.drop();
  expect(await second.run(async () => "went on")).toBe("went on");
  expect(pendingSince(roomId)).toBeNull();
});
