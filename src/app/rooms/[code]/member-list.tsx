"use client";

import { useState } from "react";
import type { Member, ModerationReply } from "@/lib/events";
import { ManageMenu, MenuItem } from "./manage-menu";
import { TransferDialog } from "./transfer-dialog";

// Seat colors by position. Full class names, so Tailwind can see them. Chat uses the same colors for names.
export const SEAT_BG = ["bg-seat-1", "bg-seat-2", "bg-seat-3", "bg-seat-4", "bg-seat-5", "bg-seat-6"];

// The server-rendered list doesn't know who is online yet, so `online` is optional until the socket answers.
export type ListedMember = Omit<Member, "online"> & { online?: boolean };

export function MemberList({
  members,
  me,
  reconnecting,
  notice,
  onTransfer,
}: {
  members: ListedMember[];
  me: string;
  reconnecting: boolean;
  // A polite announcement, such as "You're now the room master".
  notice?: string;
  onTransfer: (userId: string) => Promise<ModerationReply>;
}) {
  const [target, setTarget] = useState<{ userId: string; name: string } | null>(null);
  // Shown to the room master only. The server checks the role on every action; this is for convenience.
  const isMaster = members.some((m) => m.userId === me && m.isMaster);
  return (
    <section className="flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6" aria-labelledby="players-heading">
      {/* tabIndex -1: focus lands here when the control that had it is gone (see transfer-dialog). */}
      <h2 id="players-heading" tabIndex={-1} className="font-display text-lg font-semibold">
        Players · {members.length} of 6
      </h2>
      {/* Always mounted so screen readers announce it when the text appears. Danger pair from the guidelines. */}
      <div role="status" className="flex flex-col gap-2">
        {notice && <p className="rounded-chip bg-mint p-3 text-sm font-semibold text-ink">{notice}</p>}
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
            {isMaster && m.userId !== me && (
              <ManageMenu userId={m.userId} name={m.name}>
                <MenuItem onClick={() => setTarget({ userId: m.userId, name: m.name })}>Make room master</MenuItem>
              </ManageMenu>
            )}
          </li>
        ))}
      </ul>
      <TransferDialog
        target={isMaster ? target : null}
        gone={!!target && !members.some((m) => m.userId === target.userId)}
        onClose={() => setTarget(null)}
        onConfirm={onTransfer}
      />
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
