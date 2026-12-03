// The Socket.IO contract, shared by server.ts, src/server/ and the pages. Browser-safe.
import { z } from "zod";

export type Member = { userId: string; name: string; isMaster: boolean; online: boolean };
export type RoomSnapshot = { code: string; members: Member[] }; // members in seat order
export type EnterError = "not_found" | "closed" | "no_seat";
export type EnterReply = { ok: true; snapshot: RoomSnapshot } | { ok: false; error: EnterError };

export interface ClientToServerEvents {
  "room:enter": (payload: { code: string }, ack: (reply: EnterReply) => void) => void;
}

export interface ServerToClientEvents {
  "room:members": (payload: { members: Member[] }) => void;
}

// What clients send is untrusted: the server parses every payload with these before using it.
export const RoomEnterPayload = z.object({ code: z.string().max(32) });
