import { and, eq, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { roomBans, rooms, users } from "@/db/schema";
import { redis } from "@/lib/redis";
import { GRACE_KEY } from "./grace";
import { banMember, muteMember, transferMaster, unbanMember, unmuteMember } from "./moderation";
import { mutesOf, MUTE_MS } from "./mute";
import { createRoom, currentSeat, getOpenRoom, isBanned, joinRoom, leaveRoom } from "./rooms";

// Every test signs up its own players, so tests never share rows.
async function newPlayers(count: number) {
  const rows = await db
    .insert(users)
    .values(Array.from({ length: count }, () => ({ name: "player" })))
    .returning({ id: users.id });
  return rows.map((r) => r.id);
}

/** A room with `seated` players: the master first, then the others in seat order. */
async function newRoom(seated = 1) {
  const [master, ...others] = await newPlayers(seated);
  const created = await createRoom(master);
  if (!created.ok) throw new Error("setup: createRoom failed");
  for (const id of others) await joinRoom(id, created.code);
  return { code: created.code, roomId: created.roomId, master, others };
}

const masterOf = async (code: string) => (await getOpenRoom(code))?.members.filter((m) => m.isMaster).map((m) => m.userId);
const iso = (ms: number) => new Date(ms).toISOString();

describe("transferMaster", () => {
  test("hands the role to another seated player", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    expect(await transferMaster(master, others[1])).toEqual({ ok: true, roomId });
    expect(await masterOf(code)).toEqual([others[1]]);
  });

  test("a non-master always gets not_master, whoever the target is, and nothing changes", async () => {
    const { code, master, others } = await newRoom(3);
    const [stranger] = await newPlayers(1);
    const notMaster = { ok: false, error: "not_master" };

    expect(await transferMaster(others[0], others[1])).toEqual(notMaster);
    expect(await transferMaster(others[0], master)).toEqual(notMaster);
    expect(await transferMaster(others[0], others[0])).toEqual(notMaster); // checked before "yourself"
    expect(await transferMaster(others[0], stranger)).toEqual(notMaster); // checked before the target
    expect(await transferMaster(stranger, others[0])).toEqual(notMaster); // no seat anywhere
    expect(await masterOf(code)).toEqual([master]);
  });

  test("handing over to yourself is invalid", async () => {
    const { code, master } = await newRoom(2);
    expect(await transferMaster(master, master)).toEqual({ ok: false, error: "invalid" });
    expect(await masterOf(code)).toEqual([master]);
  });

  test("a target without a seat in the room is no_target: a stranger, a player elsewhere, one who left", async () => {
    const { code, master, others } = await newRoom(2);
    const [stranger] = await newPlayers(1);
    const { master: elsewhere } = await newRoom();
    await leaveRoom(others[0]);
    const noTarget = { ok: false, error: "no_target" };

    expect(await transferMaster(master, stranger)).toEqual(noTarget);
    expect(await transferMaster(master, elsewhere)).toEqual(noTarget);
    expect(await transferMaster(master, others[0])).toEqual(noTarget);
    expect(await masterOf(code)).toEqual([master]);
  });

  test("two hand-overs at the same moment: exactly one wins, and the other caller is no longer master", async () => {
    for (let i = 0; i < 5; i++) {
      const { code, roomId, master, others } = await newRoom(3);
      const results = await Promise.all([transferMaster(master, others[0]), transferMaster(master, others[1])]);

      const won = results.findIndex((r) => r.ok);
      expect(results[won]).toEqual({ ok: true, roomId });
      expect(results[1 - won]).toEqual({ ok: false, error: "not_master" });
      expect(await masterOf(code)).toEqual([others[won]]);
    }
  });

  test("the new master can hand over, and the old one can't anymore", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    await transferMaster(master, others[0]);
    expect(await transferMaster(master, others[1])).toEqual({ ok: false, error: "not_master" });
    expect(await transferMaster(others[0], master)).toEqual({ ok: true, roomId });
    expect(await masterOf(code)).toEqual([master]);
  });
});

/** Sessions waiting, directly or behind another waiter, on a lock held by the session `holder`. */
async function waitingBehind(holder: number) {
  const rows = await db.execute<{ n: number }>(sql`
    with recursive blocked(pid) as (
      select pid from pg_stat_activity where ${holder}::int = any(pg_blocking_pids(pid))
      union
      select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
    )
    select count(*)::int as n from blocked`);
  return rows[0].n;
}

describe("a hand-over racing a leave", () => {
  test("a hand-over to a player who is leaving is seen by the leave and passed on", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    let release!: () => void;
    let holder!: number;
    const holding = new Promise<void>((resolve) => (release = resolve));
    const locked = new Promise<void>((started) => {
      // Holds the room's row lock, so the test decides who takes it next.
      void db.transaction(async (tx) => {
        [{ holder }] = await tx.execute<{ holder: number }>(sql`select pg_backend_pid() as holder`);
        await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, roomId)).for("update");
        started();
        await holding;
      });
    });
    await locked;

    // The hand-over queues first. Then the leave frees others[0]'s seat (not yet committed) and queues
    // behind it, so the hand-over still sees others[0] seated and makes them master.
    let transfer, leave;
    try {
      transfer = transferMaster(master, others[0]);
      await vi.waitFor(async () => expect(await waitingBehind(holder)).toBe(1));
      leave = leaveRoom(others[0]);
      await vi.waitFor(async () => expect(await waitingBehind(holder)).toBe(2));
    } finally {
      release();
    }

    expect(await transfer).toEqual({ ok: true, roomId });
    expect(await leave).toEqual({ roomId, closed: false, ended: false });
    // The leave read master_id after the lock, saw the role it was just given, and passed it on.
    expect((await getOpenRoom(code))!.members).toEqual([
      { userId: master, name: "player", isMaster: true, money: null, points: null, families: null, status: null },
      { userId: others[1], name: "player", isMaster: false, money: null, points: null, families: null, status: null },
    ]);
  });

  test("a hand-over and its target's leave at the same moment always leave one seated master", async () => {
    for (let i = 0; i < 5; i++) {
      const { code, master, others } = await newRoom(3);
      const [transfer] = await Promise.all([transferMaster(master, others[0]), leaveRoom(others[0])]);
      // Either order ends with a seated master: the leave passes the role on, or the hand-over finds no seat.
      const seated = (await getOpenRoom(code))!.members;
      expect(seated.filter((m) => m.isMaster)).toHaveLength(1);
      if (!transfer.ok) expect(transfer).toEqual({ ok: false, error: "no_target" });
    }
  });
});

describe("muteMember and unmuteMember", () => {
  test("mute a seated player for 5 minutes, with the key expiring then, and unmute them", async () => {
    const { roomId, master, others } = await newRoom(3);
    const now = Date.now();
    expect(await muteMember(master, others[0], now)).toEqual({ ok: true, roomId });
    expect(await mutesOf(roomId, [master, others[0], others[1]], now)).toEqual([null, iso(now + MUTE_MS), null]);
    const ttl = await redis.pttl(`mute:${roomId}:${others[0]}`);
    expect(ttl).toBeGreaterThan(MUTE_MS - 10_000);
    expect(ttl).toBeLessThanOrEqual(MUTE_MS);

    expect(await unmuteMember(master, others[0])).toEqual({ ok: true, roomId });
    expect(await mutesOf(roomId, [others[0]], now)).toEqual([null]);
    expect(await unmuteMember(master, others[0])).toEqual({ ok: true, roomId }); // not muted: nothing to do
  });

  test("the mute ends at 5 minutes on the clock passed in, and muting again starts a fresh 5 minutes", async () => {
    const { roomId, master, others } = await newRoom(2);
    const t = Date.now();
    await muteMember(master, others[0], t);
    expect(await mutesOf(roomId, [others[0]], t + MUTE_MS - 1)).toEqual([iso(t + MUTE_MS)]);
    expect(await mutesOf(roomId, [others[0]], t + MUTE_MS)).toEqual([null]); // the key may outlive it: the time decides

    await muteMember(master, others[0], t + 60_000);
    expect(await mutesOf(roomId, [others[0]], t + MUTE_MS)).toEqual([iso(t + 60_000 + MUTE_MS)]);
  });

  test("the mute survives leaving and joining again", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    const now = Date.now();
    await muteMember(master, others[0], now);
    await leaveRoom(others[0]);
    await joinRoom(others[0], code);
    expect(await mutesOf(roomId, [others[0]], now)).toEqual([iso(now + MUTE_MS)]);
  });

  test("a non-master's mute or unmute is not_master and changes nothing", async () => {
    const { roomId, master, others } = await newRoom(3);
    const now = Date.now();
    await muteMember(master, others[1], now);
    const notMaster = { ok: false, error: "not_master" };

    expect(await muteMember(others[0], master, now)).toEqual(notMaster);
    expect(await muteMember(others[0], others[1], now + 60_000)).toEqual(notMaster);
    expect(await muteMember(others[0], others[0], now)).toEqual(notMaster);
    expect(await unmuteMember(others[0], others[1])).toEqual(notMaster);
    expect(await mutesOf(roomId, [master, others[0], others[1]], now)).toEqual([null, null, iso(now + MUTE_MS)]);
  });

  test("muting yourself is invalid, and a target without a seat is no_target", async () => {
    const { roomId, master, others } = await newRoom(2);
    const [stranger] = await newPlayers(1);
    await leaveRoom(others[0]);

    expect(await muteMember(master, master)).toEqual({ ok: false, error: "invalid" });
    expect(await unmuteMember(master, master)).toEqual({ ok: false, error: "invalid" });
    expect(await muteMember(master, stranger)).toEqual({ ok: false, error: "no_target" });
    expect(await muteMember(master, others[0])).toEqual({ ok: false, error: "no_target" });
    expect(await mutesOf(roomId, [master, others[0]])).toEqual([null, null]);
  });
});

describe("a muted player who becomes room master is unmuted", () => {
  test("by a hand-over, and only them", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    const now = Date.now();
    await muteMember(master, others[0], now);
    await muteMember(master, others[1], now);

    await transferMaster(master, others[0]);
    expect(await masterOf(code)).toEqual([others[0]]);
    expect(await mutesOf(roomId, others, now)).toEqual([null, iso(now + MUTE_MS)]);
  });

  test("when the room master's seat frees and the role passes to them", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    const now = Date.now();
    await muteMember(master, others[0], now);
    await muteMember(master, others[1], now);

    await leaveRoom(master);
    expect(await masterOf(code)).toEqual([others[0]]);
    expect(await mutesOf(roomId, others, now)).toEqual([null, iso(now + MUTE_MS)]);
  });

  test("a mute and a hand-over to the same player at the same moment never leave a muted master", async () => {
    for (let i = 0; i < 5; i++) {
      const { code, roomId, master, others } = await newRoom(2);
      await Promise.all([muteMember(master, others[0]), transferMaster(master, others[0])]);
      expect(await masterOf(code)).toEqual([others[0]]);
      expect(await mutesOf(roomId, [others[0]])).toEqual([null]);
    }
  });
});

const seatedIn = async (code: string) => (await getOpenRoom(code))!.members.map((m) => m.userId);
const banRows = (roomId: string, userId: string) =>
  db.select().from(roomBans).where(and(eq(roomBans.roomId, roomId), eq(roomBans.userId, userId)));

describe("banMember and unbanMember", () => {
  test("banning an away player frees their seat and their grace deadline, and they can't join by code", async () => {
    // Nobody here ever connected: every seat is away, with a grace deadline from joining.
    const { code, roomId, master, others } = await newRoom(3);
    expect(await banMember(master, others[0])).toEqual({ ok: true, roomId });

    expect(await currentSeat(others[0])).toBeNull();
    expect(await seatedIn(code)).toEqual([master, others[1]]);
    expect(await redis.zscore(GRACE_KEY, `${roomId}:${others[0]}`)).toBeNull();
    expect(await isBanned(roomId, others[0])).toBe(true);
    expect(await banRows(roomId, others[0])).toEqual([
      { roomId, userId: others[0], bannedBy: master, createdAt: expect.any(Date) },
    ]);
    expect(await joinRoom(others[0], code)).toEqual({ ok: false, error: "banned" });
    expect(await currentSeat(others[0])).toBeNull();
  });

  test("a banned player is told banned, not full", async () => {
    const { code, master, others } = await newRoom(6);
    await banMember(master, others[0]);
    const [newcomer] = await newPlayers(1);
    await joinRoom(newcomer, code);

    expect(await joinRoom(others[0], code)).toEqual({ ok: false, error: "banned" });
  });

  test("unbanning lets the player join again by code, without giving the seat back", async () => {
    const { code, roomId, master, others } = await newRoom(2);
    await banMember(master, others[0]);

    expect(await unbanMember(master, others[0])).toEqual({ ok: true, roomId });
    expect(await isBanned(roomId, others[0])).toBe(false);
    expect(await currentSeat(others[0])).toBeNull();
    expect(await joinRoom(others[0], code)).toMatchObject({ ok: true, code });
  });

  test("banning twice finds no seat the second time, and keeps one ban", async () => {
    const { roomId, master, others } = await newRoom(2);
    await banMember(master, others[0]);
    expect(await banMember(master, others[0])).toEqual({ ok: false, error: "no_target" });
    expect(await banRows(roomId, others[0])).toHaveLength(1);
  });

  test("a non-master's ban or unban is not_master and changes nothing (AC-10)", async () => {
    const { code, roomId, master, others } = await newRoom(3);
    const notMaster = { ok: false, error: "not_master" };

    expect(await banMember(others[0], others[1])).toEqual(notMaster);
    expect(await banMember(others[0], master)).toEqual(notMaster);
    expect(await banMember(others[0], others[0])).toEqual(notMaster);
    expect(await seatedIn(code)).toEqual([master, ...others]);
    expect(await isBanned(roomId, others[1])).toBe(false);

    await banMember(master, others[1]);
    expect(await unbanMember(others[0], others[1])).toEqual(notMaster);
    expect(await unbanMember(others[1], others[1])).toEqual(notMaster); // the banned player has no seat at all
    expect(await isBanned(roomId, others[1])).toBe(true);
  });

  test("banning or unbanning yourself is invalid; unbanning a player who isn't banned here is no_target", async () => {
    const { roomId, master, others } = await newRoom(2);
    const { master: elsewhere, others: bannedElsewhere } = await newRoom(2);
    await banMember(elsewhere, bannedElsewhere[0]);

    expect(await banMember(master, master)).toEqual({ ok: false, error: "invalid" });
    expect(await unbanMember(master, master)).toEqual({ ok: false, error: "invalid" });
    expect(await unbanMember(master, others[0])).toEqual({ ok: false, error: "no_target" });
    expect(await unbanMember(master, bannedElsewhere[0])).toEqual({ ok: false, error: "no_target" });
    expect(await isBanned(roomId, master)).toBe(false);
  });

  test("a ban and a join by the same player at the same moment end with the player banned and unseated", async () => {
    for (let i = 0; i < 5; i++) {
      const { code, roomId, master, others } = await newRoom(2);
      const [banned, joined] = await Promise.all([banMember(master, others[0]), joinRoom(others[0], code)]);
      expect(banned).toEqual({ ok: true, roomId });
      // The join either saw the seat before the ban committed (ok, nothing changed) or met the ban.
      if (!joined.ok) expect(joined).toEqual({ ok: false, error: "banned" });
      expect(await currentSeat(others[0])).toBeNull();
      expect(await isBanned(roomId, others[0])).toBe(true);
    }
  });
});
