import { eq, sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { db } from "@/db";
import { rooms, users } from "@/db/schema";
import { transferMaster } from "./moderation";
import { createRoom, getOpenRoom, joinRoom, leaveRoom } from "./rooms";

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
    expect(await leave).toEqual({ roomId, closed: false });
    // The leave read master_id after the lock, saw the role it was just given, and passed it on.
    expect((await getOpenRoom(code))!.members).toEqual([
      { userId: master, name: "player", isMaster: true },
      { userId: others[1], name: "player", isMaster: false },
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
