// The Socket.IO contract, shared by server.ts, src/server/ and the pages. Browser-safe.
import { z } from "zod";

/** `mutedUntil`: when the player's mute ends (ISO 8601, server time), or null. A mute ends without an event: compare with the clock. */
export type Member = { userId: string; name: string; isMaster: boolean; online: boolean; mutedUntil: string | null };
/** A stored chat message. `id` is the server's order: sort by it, never by arrival. `sentAt` is the server's time, ISO 8601. */
export type ChatMessage = { id: number; userId: string; name: string; body: string; sentAt: string };
// members in seat order; messages are the room's last 50, oldest first
export type RoomSnapshot = { code: string; members: Member[]; messages: ChatMessage[] };
export type EnterError = "not_found" | "closed" | "no_seat";
export type EnterReply = { ok: true; snapshot: RoomSnapshot } | { ok: false; error: EnterError };
export type ChatSendError = "invalid" | "rate_limited" | "no_seat" | "muted";
export type ChatSendReply =
  | { ok: true; message: ChatMessage }
  | { ok: false; error: Exclude<ChatSendError, "muted"> }
  | { ok: false; error: "muted"; mutedUntil: string };
/**
 * The reply to every room master tool (hand over and mute, unmute now; ban and unban later).
 * not_master: the caller isn't this room's master (checked first, whoever the target is).
 * no_target: the player acted on holds no seat in the room. invalid: a bad payload, or acting on yourself.
 */
export type ModerationError = "not_master" | "no_target" | "invalid";
export type ModerationReply = { ok: true } | { ok: false; error: ModerationError };

export interface ClientToServerEvents {
  "room:enter": (payload: { code: string }, ack: (reply: EnterReply) => void) => void;
  "chat:send": (payload: { body: string }, ack: (reply: ChatSendReply) => void) => void;
  // On success the whole room, the caller included, gets room:members with the new isMaster.
  "room:transfer": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  // 5 minutes from now, muted or not. On success the room gets room:members with the target's mutedUntil.
  "room:mute": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
  "room:unmute": (payload: { userId: string }, ack: (reply: ModerationReply) => void) => void;
}

export interface ServerToClientEvents {
  "room:members": (payload: { members: Member[] }) => void;
  "chat:message": (message: ChatMessage) => void;
}

export const MESSAGE_MAX_LENGTH = 500;

// What clients send is untrusted: the server parses every payload with these before using it.
export const RoomEnterPayload = z.object({ code: z.string().max(32) });
// The player a room master tool acts on.
export const TargetPayload = z.object({ userId: z.uuid() });
// Zod counts UTF-16 units, never fewer than the database CHECK's char_length, so a body that passes here
// always fits. Postgres text can't hold NUL, which would fail the insert instead of answering "invalid".
export const ChatSendPayload = z.object({
  body: z
    .string()
    .trim()
    .min(1)
    .max(MESSAGE_MAX_LENGTH)
    .refine((s) => !s.includes("\0")),
});
