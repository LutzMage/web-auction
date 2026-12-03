"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Member } from "@/lib/events";
import { socket } from "@/lib/socket";

// Seat colors by position. Full class names, so Tailwind can see them.
const SEAT_BG = ["bg-seat-1", "bg-seat-2", "bg-seat-3", "bg-seat-4", "bg-seat-5", "bg-seat-6"];

// The server-rendered list doesn't know who is online yet, so `online` is optional until the socket answers.
type ListedMember = Omit<Member, "online"> & { online?: boolean };

export function MemberList({ live, code, me, initialMembers }: { live: boolean; code: string; me: string; initialMembers: ListedMember[] }) {
  const router = useRouter();
  const [members, setMembers] = useState<ListedMember[]>(initialMembers);
  // True from a lost connection until the fresh snapshot arrives.
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!live) return;
    // On every (re)connect the snapshot replaces our state: simpler and safer than replaying missed events.
    const enter = () =>
      socket.emit("room:enter", { code }, (reply) => {
        if (reply.ok) {
          setMembers(reply.snapshot.members);
          setReconnecting(false);
        } else {
          // no_seat, closed or not_found: the server-rendered page knows how to show each of them.
          router.refresh();
        }
      });
    const onMembers = ({ members }: { members: Member[] }) => {
      setMembers(members);
      // Our seat was freed while we were connected (the grace ran out): let the server render the new state.
      if (!members.some((m) => m.userId === me)) router.refresh();
    };
    const onDisconnect = () => setReconnecting(true);

    socket.on("connect", enter).on("disconnect", onDisconnect).on("room:members", onMembers);
    if (socket.connected) enter();
    else socket.connect();

    return () => {
      socket.off("connect", enter).off("disconnect", onDisconnect).off("room:members", onMembers);
      // Leaving the page ends presence: the server counts a player online only while a socket is in the room.
      socket.disconnect();
    };
  }, [live, code, me, router]);

  return (
    <section className="flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6" aria-labelledby="players-heading">
      <h2 id="players-heading" className="font-display text-lg font-semibold">
        Players · {members.length} of 6
      </h2>
      {/* Always mounted so screen readers announce it when the text appears. Danger pair from the guidelines. */}
      <div role="status">
        {reconnecting && (
          <p className="rounded-chip bg-danger-soft p-3 text-sm font-semibold text-danger">
            Reconnecting… The list may be out of date until you&apos;re back.
          </p>
        )}
      </div>
      <ul className="flex flex-col gap-3">
        {members.map((m, i) => (
          <li key={m.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-surface-soft p-3">
            {/* Decorative: the name next to it is the content. Text on seat colors is always ink. */}
            <span
              aria-hidden="true"
              className={`flex size-9 shrink-0 items-center justify-center rounded-xl font-display font-bold text-ink ${SEAT_BG[i % 6]}`}
            >
              {m.name.charAt(0).toUpperCase()}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-semibold">
                {m.name}
                {m.userId === me && <span className="font-normal text-ink-soft"> (you)</span>}
              </span>
              {m.online !== undefined && <Presence online={m.online} />}
            </span>
            {m.isMaster && <span className="rounded-full bg-lemon px-3 py-1 text-sm font-semibold">Room master</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

// The word is the signal; the dot (solid or hollow) only matches it.
function Presence({ online }: { online: boolean }) {
  return (
    <span className="flex items-center gap-1.5 text-sm font-medium text-ink-soft">
      <span
        aria-hidden="true"
        className={`size-2.5 rounded-full ${online ? "bg-success" : "border-2 border-ink-soft"}`}
      />
      {online ? "online" : "away"}
    </span>
  );
}
