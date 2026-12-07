"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CallSignalIn } from "@/lib/events";
import { socket } from "@/lib/socket";
import { CallMesh, openDevice, type Kind } from "./call-mesh";
import type { ListedMember } from "./players-panel";

// After a member's call goes null while they still hold a seat, their connection stays this long: a page that reloads or
// reconnects takes the call again, with the same call id for a reconnect, and the video comes back without a new setup.
const KEEP_MS = 10_000;

export type Toggle = "off" | "asking" | "on";

// Why a device didn't turn on, as the player reads it.
function deviceNotice(kind: Kind, e: unknown) {
  const word = kind === "camera" ? "camera" : "microphone";
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return `Your browser blocked the ${word}. Allow it in the site settings, then try again.`;
  if (name === "NotFoundError" || name === "OverconstrainedError") return `No ${word} found.`;
  return `Couldn't turn on the ${word}. Try again.`;
}

// Connects the call mesh (plain code) to the socket that room-live owns, and to React state. room-live still opens and
// closes the socket and sends room:enter; this hook listens for call:signal, sends call:media, and keeps connections in
// step with the member list. `entries` goes up on every successful room:enter, when the tab's state is reported again.
export function useCall({ me, callId, members, entries }: { me: string; callId: string; members: ListedMember[]; entries: number }) {
  const mesh = useRef<CallMesh | null>(null);
  const tracks = useRef<Record<Kind, MediaStreamTrack | null>>({ camera: null, mic: null });
  // What this tab reports to the server, kept in a ref so a reconnect can send it again.
  const media = useRef({ camera: false, mic: false });
  const audio = useRef(new Map<string, HTMLAudioElement>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Which member owns each open connection: a connection outlives the member's call by KEEP_MS.
  const owners = useRef(new Map<string, string>());

  const [toggles, setToggles] = useState<Record<Kind, Toggle>>({ camera: "off", mic: "off" });
  const [notice, setNotice] = useState("");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [localCamera, setLocalCamera] = useState<MediaStream | null>(null);
  const [remoteVideo, setRemoteVideo] = useState<Record<string, MediaStream>>({});

  const report = useCallback(() => {
    socket.timeout(5000).emit("call:media", { ...media.current }, () => {
      // Phase 3 handles a refusal (a mute, or an older tab). Nothing to undo here yet.
    });
  }, []);

  const dropPeer = useCallback((id: string) => {
    mesh.current?.close(id);
    owners.current.delete(id);
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    const el = audio.current.get(id);
    if (el) {
      el.pause();
      el.srcObject = null;
      audio.current.delete(id);
    }
    setRemoteVideo((v) => {
      if (!(id in v)) return v;
      const { [id]: _gone, ...rest } = v;
      void _gone;
      return rest;
    });
  }, []);

  // The mesh lives as long as the page does, and takes the signals the server relays. It starts on mount, not once
  // room:enter is acknowledged: another player can see this tab's call and send an offer before that ack renders,
  // and an offer with no listener is lost for good. A socket reconnect keeps it, so the connections survive.
  useEffect(() => {
    const m = new CallMesh(callId, {
      send: (signal) => socket.emit("call:signal", signal),
      onTrack: (id, kind, stream) => {
        if (kind === "video") {
          setRemoteVideo((v) => ({ ...v, [id]: stream }));
          return;
        }
        // Each peer's sound plays in its own hidden element, so it keeps going with the camera off. If the browser
        // holds sound back until the player clicks something, Turn on sound plays them all.
        const el = audio.current.get(id) ?? new Audio();
        el.srcObject = stream;
        audio.current.set(id, el);
        el.play().catch(() => setSoundBlocked(true));
      },
    });
    mesh.current = m;
    const onSignal = (s: CallSignalIn) => m.signal(s);
    socket.on("call:signal", onSignal);
    const heldAudio = audio.current;
    const heldTimers = timers.current;
    const heldTracks = tracks.current;
    const heldOwners = owners.current;
    return () => {
      socket.off("call:signal", onSignal);
      m.closeAll();
      mesh.current = null;
      // Leaving the page releases the camera and microphone: the lights go off.
      for (const kind of ["camera", "mic"] as const) heldTracks[kind]?.stop();
      heldTracks.camera = heldTracks.mic = null;
      for (const el of heldAudio.values()) {
        el.pause();
        el.srcObject = null;
      }
      heldAudio.clear();
      for (const t of heldTimers.values()) clearTimeout(t);
      heldTimers.clear();
      heldOwners.clear();
    };
  }, [callId]);

  // Connections follow the member list: one per other member with a call, once we hold our own.
  useEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const mine = members.find((x) => x.userId === me)?.call;
    const wanted = new Map<string, string>(); // call id -> member
    if (mine?.id === callId) for (const x of members) if (x.userId !== me && x.call) wanted.set(x.call.id, x.userId);
    for (const [id, userId] of wanted) {
      clearTimeout(timers.current.get(id)); // their call came back in time
      timers.current.delete(id);
      owners.current.set(id, userId);
      m.open(id);
    }
    for (const id of m.ids()) {
      if (wanted.has(id) || timers.current.has(id)) continue;
      // Gone from the list: close at once. Still seated with no call (a drop): wait, in case the call comes back.
      const owner = owners.current.get(id);
      if (owner && members.some((x) => x.userId === owner)) timers.current.set(id, setTimeout(() => dropPeer(id), KEEP_MS));
      else dropPeer(id);
    }
  }, [members, me, callId, dropPeer]);

  // After every (re)entry the server has forgotten this tab's devices: say what's on now.
  useEffect(() => {
    if (entries > 0) report();
  }, [entries, report]);

  const turnOff = useCallback(
    (kind: Kind) => {
      tracks.current[kind]?.stop(); // releases the device
      tracks.current[kind] = null;
      mesh.current?.setTrack(kind, null);
      if (kind === "camera") setLocalCamera(null);
      media.current = { ...media.current, [kind]: false };
      setToggles((t) => ({ ...t, [kind]: "off" }));
      report();
    },
    [report],
  );

  const toggle = useCallback(
    async (kind: Kind) => {
      if (toggles[kind] === "asking") return;
      if (toggles[kind] === "on") return turnOff(kind);
      setToggles((t) => ({ ...t, [kind]: "asking" }));
      setNotice("");
      let track: MediaStreamTrack;
      try {
        track = await openDevice(kind);
      } catch (e) {
        // Refused or missing: it stays off, and chat, the game and everyone else's video go on.
        setToggles((t) => ({ ...t, [kind]: "off" }));
        setNotice(deviceNotice(kind, e));
        return;
      }
      track.onended = () => turnOff(kind); // the device was unplugged or taken away
      tracks.current[kind] = track;
      mesh.current?.setTrack(kind, track);
      if (kind === "camera") setLocalCamera(new MediaStream([track]));
      media.current = { ...media.current, [kind]: true };
      setToggles((t) => ({ ...t, [kind]: "on" }));
      report();
    },
    [toggles, turnOff, report],
  );

  const turnOnSound = useCallback(() => {
    for (const el of audio.current.values()) el.play().then(() => setSoundBlocked(false), () => {});
  }, []);

  return { toggles, toggle, notice, soundBlocked, turnOnSound, localCamera, remoteVideo };
}
