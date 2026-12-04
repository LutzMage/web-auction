import { Server } from "socket.io";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { auth } from "@/auth";
import { db } from "@/db";
import { users } from "@/db/schema";
import { type AppServer, setIo } from "@/server/io";
import { currentSeat, getOpenRoom } from "@/server/rooms";
import { createRoom, joinRoom, leaveRoom } from "./rooms";

vi.mock("@/auth", () => ({ auth: vi.fn() }));
// redirect() throws to end the action; the thrown value carries the target so tests can read it.
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect to ${url}`);
  }
}

async function redirectOf(action: Promise<unknown>) {
  const err = await action.then(() => null, (e: unknown) => e);
  if (!(err instanceof Redirect)) throw new Error(`expected a redirect, got ${err}`);
  return err.url;
}

async function signIn() {
  const [user] = await db.insert(users).values({ name: "player" }).returning({ id: users.id });
  vi.mocked(auth).mockResolvedValue({ user: { id: user.id }, expires: "" } as never);
  return user.id;
}

function codeForm(code: string) {
  const form = new FormData();
  form.set("code", code);
  return form;
}

// The actions reach Socket.IO through getIo(); a server without clients is enough to see what they broadcast.
const io: AppServer = new Server();
setIo(io);
const broadcastTo = vi.spyOn(io, "to");

beforeEach(() => {
  vi.mocked(auth).mockReset();
  broadcastTo.mockClear();
});

describe("signed out", () => {
  test.each([
    ["createRoom", () => createRoom()],
    ["joinRoom", () => joinRoom({}, codeForm("K7QX3M"))],
    ["leaveRoom", () => leaveRoom()],
  ])("%s redirects home", async (_, action) => {
    vi.mocked(auth).mockResolvedValue(null as never);
    expect(await redirectOf(action())).toBe("/");
  });
});

test("create a room, join it, leave it", async () => {
  const master = await signIn();
  const url = await redirectOf(createRoom());
  expect(url).toMatch(/^\/rooms\/[2-9A-HJKMNP-Z]{6}$/);
  const code = url.slice("/rooms/".length);
  const { roomId, code: seatedIn } = (await currentSeat(master))!;
  expect(seatedIn).toBe(code);

  // Pressing Create again with a seat lands on the room you're in.
  expect(await redirectOf(createRoom())).toBe(url);

  const guest = await signIn();
  expect(await redirectOf(joinRoom({}, codeForm(code.toLowerCase())))).toBe(url);
  expect(await currentSeat(guest)).toMatchObject({ code });
  expect(broadcastTo).toHaveBeenCalledWith(`room:${roomId}`); // the others see the new member
  broadcastTo.mockClear();

  expect(await redirectOf(leaveRoom())).toBe("/");
  expect(await currentSeat(guest)).toBeNull();
  expect((await getOpenRoom(code))!.members).toHaveLength(1);
  expect(broadcastTo).toHaveBeenCalledWith(`room:${roomId}`); // and see them leave right away
});

test("a failed join returns the error and stays on the page", async () => {
  await signIn();
  expect(await joinRoom({}, codeForm("ZZZZZ2"))).toEqual({ error: "not_found" });
  expect(await joinRoom({}, new FormData())).toEqual({ error: "not_found" });
  expect(await joinRoom({}, codeForm("x".repeat(10_000)))).toEqual({ error: "not_found" });
});
