"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CallSignalIn } from "@/lib/events";
import { socket } from "@/lib/socket";
import { CallMesh, openDevice, type Kind } from "./call-mesh";
import { isMuted } from "./clock";
import { Levels } from "./levels";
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
// closes the socket and sends room:enter; this hook listens for call:signal and call:moved, sends call:media and
// call:here, and keeps connections in step with the member list. `entries` goes up on every successful room:enter, when
// the tab's state is reported again. `now` is the page's clock, which moves when a mute ends.
export function useCall({
  me,
  callId,
  members,
  entries,
  now,
}: {
  me: string;
  callId: string;
  members: ListedMember[];
  entries: number;
  now: number;
}) {
  const mesh = useRef<CallMesh | null>(null);
  const levels = useRef<Levels | null>(null);
  const tracks = useRef<Record<Kind, MediaStreamTrack | null>>({ camera: null, mic: null });
  // What this tab reports to the server, kept in a ref so a reconnect can send it again.
  const media = useRef({ camera: false, mic: false });
  const audio = useRef(new Map<string, HTMLAudioElement>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Which member owns each open connection: a connection outlives the member's call by KEEP_MS.
  const owners = useRef(new Map<string, string>());
  // The latest list and clock, for callbacks that run outside a render (a track arriving).
  const latest = useRef({ members, now, away: false });

  const [toggles, setToggles] = useState<Record<Kind, Toggle>>({ camera: "off", mic: "off" });
  const [notice, setNotice] = useState("");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [localCamera, setLocalCamera] = useState<MediaStream | null>(null);
  const [remoteVideo, setRemoteVideo] = useState<Record<string, MediaStream>>({});
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  // Call ids whose connection has failed or stalled.
  const [failing, setFailing] = useState<Record<string, true>>({});
  // call:moved arrived: a newer tab of ours holds the call. Cleared when we take it back.
  const [moved, setMoved] = useState(false);
  // When the server refused the microphone because of a mute, before the member list shows it.
  const [refusedUntil, setRefusedUntil] = useState<string | null>(null);

  const mine = members.find((x) => x.userId === me);
  // Not this tab's call: another tab holds it (call:moved, or the list shows another id), or nobody does (the call tab
  // closed). Only after an entry, so the list we render is one the server built for this tab.
  const away = entries > 0 && !!mine && (moved || mine.call?.id !== callId);
  const mutedUntil = isMuted(mine?.mutedUntil, now) ? mine!.mutedUntil! : refusedUntil;

  // A refusal arrives as a reply, a mute as a list update: both end up in `mutedUntil`, and the effects below react to it.
  const report = useCallback(() => {
    socket.timeout(5000).emit("call:media", { ...media.current }, (err, reply) => {
      if (err || reply.ok) return;
      // not_call_tab is ignored on purpose: it also answers a click that beats this tab's room:enter after a (re)connect,
      // and the report is sent again once the entry succeeds. A tab that lost the call hears call:moved or sees the list.
      if (reply.error === "muted") setRefusedUntil(reply.mutedUntil);
    });
  }, []);

  const dropPeer = useCallback((id: string) => {
    mesh.current?.close(id);
    levels.current?.remove(id);
    owners.current.delete(id);
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    const el = audio.current.get(id);
    if (el) {
      el.pause();
      el.srcObject = null;
      audio.current.delete(id);
    }
    const without = <T,>(v: Record<string, T>) => {
      if (!(id in v)) return v;
      const { [id]: _gone, ...rest } = v;
      void _gone;
      return rest;
    };
    setRemoteVideo(without);
    setFailing(without);
  }, []);

  useEffect(() => {
    latest.current = { members, now, away };
  });

  // The mesh lives as long as the page does, and takes the signals the server relays. It starts on mount, not once
  // room:enter is acknowledged: another player can see this tab's call and send an offer before that ack renders,
  // and an offer with no listener is lost for good. A socket reconnect keeps it, so the connections survive.
  useEffect(() => {
    const lv = new Levels(setSpeaking);
    levels.current = lv;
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
        const owner = latest.current.members.find((x) => x.userId === owners.current.get(id));
        el.muted = isMuted(owner?.mutedUntil, latest.current.now);
        audio.current.set(id, el);
        el.play().catch(() => setSoundBlocked(true));
        lv.add(id, stream.getAudioTracks()[0]);
      },
      onTrouble: (id, trouble) =>
        setFailing((f) => {
          if (trouble === (id in f)) return f;
          if (trouble) return { ...f, [id]: true };
          const { [id]: _ok, ...rest } = f;
          void _ok;
          return rest;
        }),
    });
    mesh.current = m;
    const onSignal = (s: CallSignalIn) => m.signal(s);
    const onMoved = () => setMoved(true);
    socket.on("call:signal", onSignal);
    socket.on("call:moved", onMoved);
    // A browser keeps the audio context suspended until the player has used the page: any click or key will do.
    const wake = () => lv.resume();
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    const heldAudio = audio.current;
    const heldTimers = timers.current;
    const heldTracks = tracks.current;
    const heldOwners = owners.current;
    return () => {
      socket.off("call:signal", onSignal);
      socket.off("call:moved", onMoved);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      m.closeAll();
      mesh.current = null;
      lv.close();
      levels.current = null;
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
    const wanted = new Map<string, string>(); // call id -> member
    if (mine?.call?.id === callId) for (const x of members) if (x.userId !== me && x.call) wanted.set(x.call.id, x.userId);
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
  }, [members, me, mine, callId, dropPeer]);

  // After every (re)entry the server has forgotten this tab's devices: say what's on now.
  useEffect(() => {
    if (entries > 0) report();
  }, [entries, report]);

  const turnOff = useCallback(
    (kind: Kind, tell = true) => {
      tracks.current[kind]?.stop(); // releases the device
      tracks.current[kind] = null;
      mesh.current?.setTrack(kind, null);
      if (kind === "camera") setLocalCamera(null);
      else levels.current?.remove(callId);
      media.current = { ...media.current, [kind]: false };
      setToggles((t) => ({ ...t, [kind]: "off" }));
      if (tell) report();
    },
    [report, callId],
  );

  // Moved to another tab: this one stops sending and plays nothing, at once. Nothing is reported: the server already
  // knows, and it would only refuse.
  useEffect(() => {
    if (!away) return;
    turnOff("camera", false);
    turnOff("mic", false);
    for (const id of mesh.current?.ids() ?? []) dropPeer(id);
  }, [away, turnOff, dropPeer]);

  // A mute starts, or the server refuses the microphone for one: the microphone goes off, and stays off when the mute
  // ends. (The server has already set it to off for the room; this releases the device.)
  const muteKey = mutedUntil ?? "";
  useEffect(() => {
    if (muteKey && media.current.mic) turnOff("mic");
  }, [muteKey, turnOff]);

  // A refusal has no event to end it either: forget it when its time is up.
  useEffect(() => {
    if (!refusedUntil) return;
    const id = setTimeout(() => setRefusedUntil(null), Math.max(0, Date.parse(refusedUntil) - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [refusedUntil]);

  // Every other page silences a muted member whatever their page sends. The camera is unaffected.
  useEffect(() => {
    for (const [id, el] of audio.current) {
      const owner = members.find((x) => x.userId === owners.current.get(id));
      el.muted = isMuted(owner?.mutedUntil, now);
    }
  }, [members, now]);

  const toggle = useCallback(
    async (kind: Kind) => {
      if (toggles[kind] === "asking" || (kind === "mic" && mutedUntil)) return;
      levels.current?.resume(); // a click: the audio context may start now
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
      // The call moved while the browser was asking: this tab sends nothing now.
      if (latest.current.away) {
        track.stop();
        setToggles((t) => ({ ...t, [kind]: "off" }));
        return;
      }
      track.onended = () => turnOff(kind); // the device was unplugged or taken away
      tracks.current[kind] = track;
      mesh.current?.setTrack(kind, track);
      if (kind === "camera") setLocalCamera(new MediaStream([track]));
      else levels.current?.add(callId, track);
      media.current = { ...media.current, [kind]: true };
      setToggles((t) => ({ ...t, [kind]: "on" }));
      report();
    },
    [toggles, mutedUntil, turnOff, report, callId],
  );

  // Use the call here: this tab becomes the call tab and the other one gets call:moved.
  const takeCall = useCallback(() => {
    levels.current?.resume();
    socket.timeout(5000).emit("call:here", (err) => {
      if (err) return;
      setMoved(false);
      report(); // everything is off in a tab that has just taken the call
    });
  }, [report]);

  const turnOnSound = useCallback(() => {
    levels.current?.resume();
    for (const el of audio.current.values()) el.play().then(() => setSoundBlocked(false), () => {});
  }, []);

  return { toggles, toggle, notice, soundBlocked, turnOnSound, localCamera, remoteVideo, speaking, failing, away, mutedUntil, takeCall };
}
