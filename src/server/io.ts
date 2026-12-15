import type { Server } from "socket.io";
import type { ClientToServerEvents, ServerToClientEvents } from "@/lib/events";

export type SocketData = {
  /** Set by the auth middleware in server.ts from the Auth.js session. */
  user: { id: string; name: string };
  /** The room this socket last entered, and its tab's callId: what call:here needs. */
  call?: { roomId: string; callId: string };
};
/** The Socket.IO room of everyone in a game room. */
export const roomChannel = (roomId: string) => `room:${roomId}`;

export type AppServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

// Next.js bundles Server Actions and route handlers apart from server.ts, so a plain module
// variable would be a second, empty copy there. globalThis is the one thing both share.
const store = globalThis as typeof globalThis & { io?: AppServer };

export function setIo(io: AppServer) {
  store.io = io;
}

export function getIo(): AppServer {
  if (!store.io) throw new Error("The Socket.IO server isn't running. Start the app with server.ts (npm run dev).");
  return store.io;
}
