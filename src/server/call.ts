// The room's call (spec 006): which tab of each seated player is in it, with its camera and microphone, and the
// relay of WebRTC signals between call tabs. In memory, as the spec says: a restart loses it, and every page
// enters again and reports its camera and microphone when it reconnects. presence.ts calls this module.
import type { MemberCall } from "@/lib/events";
import type { AppServer } from "./io";

type CallTab = { roomId: string; callId: string; socketId: string; camera: boolean; mic: boolean };
type CallState = {
  // A player's call tab, by user id. A player holds one seat, so one call tab at most.
  tabs: Map<string, CallTab>;
  // Who each callId belongs to: tied on its first room:enter, freed when that player's seat frees. Also how a
  // signal's `to` finds its tab.
  owners: Map<string, string>;
};

// Next.js bundles Server Actions apart from server.ts (see io.ts), and a Leave runs freeSeat there: globalThis
// keeps one copy of the call for both.
const store = globalThis as typeof globalThis & { call?: CallState };
const state = (store.call ??= { tabs: new Map(), owners: new Map() });

/**
 * On room:enter, once the tab has joined its room's channel and its seat is checked. The tab becomes its player's
 * call tab if it's fresh, already holds the call (a reconnect: same callId, new socket), or the tab that held it
 * is gone. It starts with camera and microphone off: the page reports them after each entry. An id that belongs
 * to another player gets no call. The caller makes sure the socket is still connected, in the same tick.
 */
export function enterCall(io: AppServer, roomId: string, userId: string, socketId: string, callId: string, fresh: boolean): void {
  const owner = state.owners.get(callId);
  if (owner !== undefined && owner !== userId) return;
  state.owners.set(callId, userId);
  const held = state.tabs.get(userId);
  const holderGone = !held || held.roomId !== roomId || !io.sockets.sockets.has(held.socketId);
  if (fresh || held?.callId === callId || holderGone) {
    state.tabs.set(userId, { roomId, callId, socketId, camera: false, mic: false });
  }
}

/** The member's call in this room, for the member builder. */
export function callOf(roomId: string, userId: string): MemberCall | null {
  const tab = state.tabs.get(userId);
  return tab?.roomId === roomId ? { id: tab.callId, camera: tab.camera, mic: tab.mic } : null;
}

/** Stores the call tab's camera and microphone. The room's id when this socket is its player's call tab, else null. */
export function setMedia(userId: string, socketId: string, media: { camera: boolean; mic: boolean }): string | null {
  const tab = state.tabs.get(userId);
  if (tab?.socketId !== socketId) return null;
  tab.camera = media.camera;
  tab.mic = media.mic;
  return tab.roomId;
}

/**
 * Where a signal from this socket to the call tab `to` goes: only from a call tab, to another call tab in the
 * same room. `from` is the sender's own callId, so nobody can pose as another tab. Null when it must be dropped.
 */
export function signalRoute(userId: string, socketId: string, to: string): { from: string; socketId: string } | null {
  const sender = state.tabs.get(userId);
  if (sender?.socketId !== socketId) return null;
  const owner = state.owners.get(to);
  const recipient = owner === undefined ? undefined : state.tabs.get(owner);
  if (!recipient || recipient === sender || recipient.callId !== to || recipient.roomId !== sender.roomId) return null;
  return { from: sender.callId, socketId: recipient.socketId };
}

/**
 * A socket disconnected. If it was its player's call tab, they have no call until a tab enters again: the room's
 * id is returned, so the room hears it. A socket that isn't the call tab (an old one, after a reconnect took the
 * call with a new socket) changes nothing.
 */
export function dropCallTab(userId: string, socketId: string): string | null {
  const tab = state.tabs.get(userId);
  if (tab?.socketId !== socketId) return null;
  state.tabs.delete(userId);
  return tab.roomId;
}

/** The player's seat freed (a leave, a ban or the grace sweep): no call, and their ids are free again. */
export function clearCall(userId: string): void {
  state.tabs.delete(userId);
  for (const [callId, owner] of state.owners) if (owner === userId) state.owners.delete(callId);
}
