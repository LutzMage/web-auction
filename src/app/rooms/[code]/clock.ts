"use client";

import { useEffect, useState } from "react";

// 24-hour local time, HH:MM.
export const time = (at: string | number) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

// The current time, refreshed once when the next deadline passes (not every second). A mute ends without
// any server event, so each page flips its own state at `mutedUntil`: callers compare a deadline with this value.
// The server still checks the real time on every message, so a page with a wrong clock can only look wrong.
export function useClockAt(deadlines: (string | null | undefined)[]) {
  const [now, setNow] = useState(() => Date.now());
  // A string key, so the effect reruns when the set of deadlines changes but not on every render.
  const key = deadlines.filter(Boolean).join();
  useEffect(() => {
    const next = Math.min(...key.split(",").map((d) => Date.parse(d)).filter((t) => t > now));
    if (!Number.isFinite(next)) return;
    // +50ms so the timer never fires just before the deadline and sees it as still in the future.
    const id = setTimeout(() => setNow(Date.now()), next - Date.now() + 50);
    return () => clearTimeout(id);
  }, [key, now]);
  return now;
}

export const isMuted = (mutedUntil: string | null | undefined, now: number) => !!mutedUntil && Date.parse(mutedUntil) > now;
