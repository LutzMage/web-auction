import Redis from "ioredis";

// Server-only. Live state (see docs/intent.MD) and rate-limit counters.
// One client per process, for the same reason as the database pool in src/db/index.ts.
const store = globalThis as typeof globalThis & { redis?: Redis };

export const redis = (store.redis ??= new Redis(process.env.REDIS_URL!));
