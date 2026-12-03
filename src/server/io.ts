import type { Server } from "socket.io";

// Next.js bundles Server Actions and route handlers apart from server.ts, so a plain module
// variable would be a second, empty copy there. globalThis is the one thing both share.
const store = globalThis as typeof globalThis & { io?: Server };

export function setIo(io: Server) {
  store.io = io;
}

export function getIo(): Server {
  if (!store.io) throw new Error("The Socket.IO server isn't running. Start the app with server.ts (npm run dev).");
  return store.io;
}
