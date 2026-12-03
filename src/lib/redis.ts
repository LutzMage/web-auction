import Redis from "ioredis";

// Server-only. Meant for live game state (see docs/intent.MD); nothing uses it yet.
export const redis = new Redis(process.env.REDIS_URL!);
