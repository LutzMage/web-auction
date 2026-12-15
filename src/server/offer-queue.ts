// Each room's arrival order (spec 005): chat messages being read and bid box offers apply in the order they
// reached the server, whatever order their reads finish in. In memory, as the spec says: one process holds the
// sockets and makes the reads, and a read still running when the server restarts is lost either way.

export type Ticket = {
  arrivedAt: number;
  /** Runs `apply` once every earlier entry in the room has applied or dropped, then frees this entry's place. */
  run<T>(apply: () => Promise<T>): Promise<T>;
  /** This entry won't apply (not readable, refused, failed early). Safe to call again, or after run. */
  drop(): void;
};

type Entry = { arrivedAt: number; done: boolean };
type RoomQueue = { pending: Entry[]; tail: Promise<void> };

// On globalThis like io.ts's server: Next.js bundles Server Actions apart, and a second copy of this map would
// see no reads.
const store = globalThis as typeof globalThis & { offerQueues?: Map<string, RoomQueue> };
const queues = (store.offerQueues ??= new Map());

/**
 * Notes an entry at its arrival. Call it before the handler's first `await`, so the order is exactly the order
 * events reached the server.
 */
export function arrive(roomId: string, arrivedAt: number): Ticket {
  let queue = queues.get(roomId);
  if (!queue) queues.set(roomId, (queue = { pending: [], tail: Promise.resolve() }));
  const q = queue;
  const entry: Entry = { arrivedAt, done: false };
  q.pending.push(entry);
  const earlier = q.tail;
  let release!: () => void;
  q.tail = new Promise<void>((resolve) => (release = resolve));

  // Leaves the hold at once; the entries behind it still wait for the ones before it.
  const finish = () => {
    if (entry.done) return false;
    entry.done = true;
    q.pending.splice(q.pending.indexOf(entry), 1);
    // Every entry is done, so none is left to order: a new arrival can start a fresh queue.
    if (q.pending.length === 0 && queues.get(roomId) === q) queues.delete(roomId);
    return true;
  };
  let started = false;
  return {
    arrivedAt,
    async run(apply) {
      if (started || entry.done) throw new Error("this entry already ran or dropped");
      started = true;
      await earlier;
      try {
        return await apply();
      } finally {
        finish();
        release();
      }
    },
    drop() {
      if (started || !finish()) return;
      void earlier.then(release);
    },
  };
}

/** The oldest arrival in the room not yet applied or dropped, or null. The sale waits while it's before the end. */
export function pendingSince(roomId: string): number | null {
  return queues.get(roomId)?.pending[0]?.arrivedAt ?? null;
}
