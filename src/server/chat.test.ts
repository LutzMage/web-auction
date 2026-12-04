import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { users } from "@/db/schema";
import { lastMessages, sendMessage } from "./chat";
import { createRoom, currentSeat } from "./rooms";

// Wrapped so the race test can make every send reach the rate limiter in the same tick.
vi.mock("./rooms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./rooms")>();
  return { ...actual, currentSeat: vi.fn(actual.currentSeat) };
});

// Every test signs up its own players, so tests never share rows or rate-limit keys.
async function newPlayer() {
  const [row] = await db.insert(users).values({ name: "player" }).returning({ id: users.id });
  return row.id;
}

async function seatedPlayer() {
  const userId = await newPlayer();
  const created = await createRoom(userId);
  if (!created.ok) throw new Error("setup: createRoom failed");
  return { userId, roomId: created.roomId };
}

const accepted = (results: { ok: boolean }[]) => results.filter((r) => r.ok).length;

describe("sendMessage", () => {
  test("stores the message in the player's room and returns it with the server's time", async () => {
    const { userId, roomId } = await seatedPlayer();
    const before = Date.now();
    const sent = await sendMessage(userId, "hello");
    expect(sent).toMatchObject({ ok: true, roomId, message: { userId, name: "player", body: "hello" } });
    if (!sent.ok) return;
    expect(Date.parse(sent.message.sentAt)).toBeGreaterThanOrEqual(before - 1000); // DB and Node clocks may differ slightly
    expect(await lastMessages(roomId)).toEqual([sent.message]);
  });

  test("refuses a player without a seat", async () => {
    expect(await sendMessage(await newPlayer(), "hello")).toEqual({ ok: false, error: "no_seat" });
  });

  test("ids increase in send order", async () => {
    const { userId, roomId } = await seatedPlayer();
    for (const body of ["one", "two", "three"]) await sendMessage(userId, body);
    const stored = await lastMessages(roomId);
    expect(stored.map((m) => m.body)).toEqual(["one", "two", "three"]);
    expect(stored[0].id).toBeLessThan(stored[1].id);
    expect(stored[1].id).toBeLessThan(stored[2].id);
  });
});

describe("the chat rate limit", () => {
  test("refuses the 11th message within 10 seconds, and accepts again once the first leaves the window", async () => {
    const { userId, roomId } = await seatedPlayer();
    const start = Date.now();
    for (let i = 0; i < 10; i++) expect((await sendMessage(userId, `m${i}`, start + i)).ok).toBe(true);

    expect(await sendMessage(userId, "too fast", start + 9_999)).toEqual({ ok: false, error: "rate_limited" });
    expect((await sendMessage(userId, "first one aged out", start + 10_000)).ok).toBe(true);
    // The second accepted send (start + 1) is still in the window.
    expect(await sendMessage(userId, "still too fast", start + 10_000)).toEqual({ ok: false, error: "rate_limited" });
    expect(await lastMessages(roomId)).toHaveLength(11);
  });

  test("a sliding window: no burst of 20 around a boundary", async () => {
    const { userId } = await seatedPlayer();
    const start = Date.now();
    const late = [];
    for (let i = 0; i < 10; i++) late.push(await sendMessage(userId, "late", start + 9_000 + i));
    const early = [];
    for (let i = 0; i < 10; i++) early.push(await sendMessage(userId, "early", start + 10_500 + i));
    expect(accepted(late)).toBe(10);
    expect(accepted(early)).toBe(0);
  });

  test("two tabs sending at the same moment can't get past 10", async () => {
    const { userId, roomId } = await seatedPlayer();
    // Real seat lookups return at staggered times and hide the race. Answered at once, all 20 sends hit
    // the limiter together: the case a separate count-then-add would let through.
    const seat = await currentSeat(userId);
    for (let i = 0; i < 20; i++) vi.mocked(currentSeat).mockResolvedValueOnce(seat);
    const now = Date.now();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => sendMessage(userId, `tab ${i % 2}`, now)));
    expect(accepted(results)).toBe(10);
    expect(results.filter((r) => !r.ok)).toEqual(Array(10).fill({ ok: false, error: "rate_limited" }));
    expect(await lastMessages(roomId)).toHaveLength(10);
  });
});
