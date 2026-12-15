import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { users } from "@/db/schema";
import { lastMessages, sendMessage, storeLine } from "./chat";
import { clearMute, MUTE_MS, startMute } from "./mute";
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
    expect(sent).toMatchObject({ ok: true, roomId, message: { from: "player", userId, name: "player", body: "hello" } });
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

describe("the auction master's lines", () => {
  test("are stored among players' messages, in order, with no user and the name Auction master", async () => {
    const { userId, roomId } = await seatedPlayer();
    const sent = await sendMessage(userId, "200");
    const line = await storeLine(roomId, "player, $200 is in. 10 seconds!");
    expect(line).toEqual({
      id: expect.any(Number),
      from: "auction_master",
      userId: null,
      name: "Auction master",
      body: "player, $200 is in. 10 seconds!",
      sentAt: expect.any(String),
    });
    expect(await lastMessages(roomId)).toEqual([sent.ok && sent.message, line]);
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

describe("a muted player", () => {
  test("has their messages refused with the end time, and the refusals don't count toward the rate limit", async () => {
    // The chat reads only the mute key, so the player's own room will do.
    const { userId, roomId } = await seatedPlayer();
    const start = Date.now();
    await startMute(roomId, userId, start);
    const muted = { ok: false, error: "muted", mutedUntil: new Date(start + MUTE_MS).toISOString() };
    for (let i = 0; i < 10; i++) expect(await sendMessage(userId, `m${i}`, start + i)).toEqual(muted);

    await clearMute(roomId, userId);
    // 10 more in the same 10 seconds: had the refused ones taken slots, these would be rate limited.
    for (let i = 10; i < 20; i++) expect((await sendMessage(userId, `m${i}`, start + i)).ok).toBe(true);
    expect(await sendMessage(userId, "11th", start + 20)).toEqual({ ok: false, error: "rate_limited" });
    expect((await lastMessages(roomId)).map((m) => m.body)).toEqual(Array.from({ length: 10 }, (_, i) => `m${i + 10}`));
  });

  test("can send again once the end time has passed", async () => {
    const { userId, roomId } = await seatedPlayer();
    const start = Date.now();
    await startMute(roomId, userId, start);
    expect(await sendMessage(userId, "early", start + MUTE_MS - 1)).toMatchObject({ ok: false, error: "muted" });
    expect(await sendMessage(userId, "on time", start + MUTE_MS)).toMatchObject({ ok: true });
  });
});
