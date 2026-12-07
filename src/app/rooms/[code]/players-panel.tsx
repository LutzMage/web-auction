"use client";

import { useState } from "react";
import type { BannedPlayer, Member, ModerationReply } from "@/lib/events";
import { isMuted, time } from "./clock";
import { familiesText } from "./game-text";
import { secondaryButton } from "@/components/button-styles";
import { ManageMenu, MenuItem } from "./manage-menu";
import { moderationReason } from "./moderation-reason";
import { ConfirmDialog, type ConfirmTarget } from "./confirm-dialog";

const unbanButtonId = (userId: string) => `unban-${userId}`;

// Seat colors by position. Full class names, so Tailwind can see them. Chat uses the same colors for names.
export const SEAT_BG = ["bg-seat-1", "bg-seat-2", "bg-seat-3", "bg-seat-4", "bg-seat-5", "bg-seat-6"];

// The server-rendered list doesn't know who is online yet, so `online` is optional until the socket answers.
// The same goes for `mutedUntil`. The game fields come with the first render (null with no game), so they're required.
export type ListedMember = Omit<Member, "online" | "mutedUntil"> & { online?: boolean; mutedUntil?: string | null };

export type ModerationEvent = "room:transfer" | "room:mute" | "room:unmute" | "room:ban" | "room:unban";

export function PlayersPanel({
  members,
  bans,
  me,
  markedId,
  reconnecting,
  notice,
  now,
  onModerate,
}: {
  members: ListedMember[];
  bans: BannedPlayer[];
  me: string;
  // The player marked in the running auction, or null.
  markedId: string | null;
  reconnecting: boolean;
  // A polite announcement, such as "You're now the room master".
  notice?: string;
  // The page's clock, which moves when a mute ends, so the tag disappears by itself.
  now: number;
  onModerate: (event: ModerationEvent, userId: string) => Promise<ModerationReply>;
}) {
  // Why the last mute or unmute was refused. It shows in the status region: the menu has closed by then.
  const [refusal, setRefusal] = useState<string | null>(null);
  const moderate = async (m: { userId: string; name: string }, event: ModerationEvent) => {
    setRefusal(null);
    const reply = await onModerate(event, m.userId);
    if (!reply.ok) setRefusal(moderationReason(reply.error, m.name, event === "room:unban"));
  };
  const [target, setTarget] = useState<ConfirmTarget | null>(null);
  // Shown to the room master only. The server checks the role on every action; this is for convenience.
  const isMaster = members.some((m) => m.userId === me && m.isMaster);
  return (
    <section className="flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6" aria-labelledby="players-heading">
      {/* tabIndex -1: focus lands here when the control that had it is gone (see confirm-dialog). */}
      <h2 id="players-heading" tabIndex={-1} className="font-display text-lg font-semibold">
        Players · {members.length} of 6
      </h2>
      {/* Always mounted so screen readers announce it when the text appears. Danger pair from the guidelines. */}
      <div role="status" className="flex flex-col gap-2">
        {notice && <p className="rounded-chip bg-mint p-3 text-sm font-semibold text-ink">{notice}</p>}
        {refusal && <p className="rounded-chip bg-danger-soft p-3 text-sm font-semibold text-danger">{refusal}</p>}
        {reconnecting && (
          <p className="rounded-chip bg-danger-soft p-3 text-sm font-semibold text-danger">
            Reconnecting… The list may be out of date until you&apos;re back.
          </p>
        )}
      </div>
      {/* One slot per seat: six columns on wide screens, so a tile keeps its size whoever is seated. They wrap to 3 and 2. */}
      <ul aria-label="Players" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {members.map((m, i) => (
          <li key={m.userId} className="flex min-w-0 flex-col gap-2 rounded-[18px] bg-surface-soft p-1.5">
            {/* The view. Phase 2 puts the player's video here; for now it's the avatar, which is decorative: the name below is the content. */}
            <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden rounded-[14px] bg-page">
              <span
                aria-hidden="true"
                className={`flex size-16 shrink-0 items-center justify-center rounded-2xl font-display text-2xl font-bold text-ink ${SEAT_BG[i % 6]} ${m.online === false ? "opacity-50" : ""}`}
              >
                {m.name.charAt(0).toUpperCase()}
              </span>
              <span className="absolute left-1.5 top-1.5 flex flex-wrap gap-1">
                {m.userId === me && <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-bold">You</span>}
                {m.userId === markedId && <span className="rounded-full bg-bubblegum px-2.5 py-0.5 text-xs font-bold">Marked</span>}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 px-1.5 pb-1.5">
              <p className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate font-semibold">{m.name}</span>
                {/* null: no game runs, or the player isn't in it. Show nothing, not "$0". */}
                {m.money !== null && <span className="shrink-0 font-display font-bold">${m.money}</span>}
              </p>
              {/* One wrapping line, so points and cards fall to the next line at 360px instead of squeezing the name. */}
              <p className="flex flex-wrap items-center gap-x-3 text-sm font-medium text-ink-soft">
                {m.online !== undefined && <Presence online={m.online} />}
                {m.points !== null && <span>{m.points} pts</span>}
                {m.families !== null && <span>{familiesText(m.families)}</span>}
              </p>
              <div className="flex flex-wrap gap-1.5 empty:hidden">
                {m.isMaster && <span className="rounded-full bg-lemon px-3 py-1 text-sm font-semibold">Room master</span>}
                {/* The word, not a color: why this player isn't bidding. */}
                {m.status === "done" && <span className="rounded-full bg-mint px-3 py-1 text-sm font-semibold">Done</span>}
                {m.status === "out" && <span className="rounded-full bg-sky px-3 py-1 text-sm font-semibold">Out of money</span>}
                {m.status === "watching" && <span className="rounded-full bg-sky px-3 py-1 text-sm font-semibold">Watching</span>}
                {/* Text, not only color: "Muted until 21:45". */}
                {isMuted(m.mutedUntil, now) && (
                  <span className="rounded-full bg-bubblegum px-3 py-1 text-sm font-semibold">Muted until {time(m.mutedUntil!)}</span>
                )}
              </div>
              {isMaster && m.userId !== me && (
                <ManageMenu userId={m.userId} name={m.name}>
                  {/* Acts at once, no dialog: it ends by itself and can be undone. */}
                  {isMuted(m.mutedUntil, now) ? (
                    <MenuItem onClick={() => moderate(m, "room:unmute")}>Unmute</MenuItem>
                  ) : (
                    <MenuItem onClick={() => moderate(m, "room:mute")}>Mute for 5 minutes</MenuItem>
                  )}
                  <MenuItem onClick={() => setTarget({ action: "transfer", userId: m.userId, name: m.name })}>Make room master</MenuItem>
                  <MenuItem onClick={() => setTarget({ action: "ban", userId: m.userId, name: m.name })}>Ban</MenuItem>
                </ManageMenu>
              )}
            </div>
          </li>
        ))}
      </ul>
      {/* Banned players are listed for the room master only. */}
      {isMaster && bans.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="font-display text-base font-semibold">Banned · {bans.length}</h3>
          <ul aria-label="Banned players" className="flex flex-col gap-3">
            {bans.map((b, i) => (
              <li key={b.userId} className="flex items-center gap-3 rounded-2xl bg-surface-soft p-3">
                <span className="min-w-0 flex-1 truncate font-semibold">{b.name}</span>
                <button
                  type="button"
                  id={unbanButtonId(b.userId)}
                  onClick={() => {
                    // The row is about to disappear, and with it the focused button: hand focus to a neighbor
                    // (or the list heading when none is left) now, so a keyboard player never lands on <body>.
                    const next = bans[i + 1] ?? bans[i - 1];
                    document.getElementById(next ? unbanButtonId(next.userId) : "players-heading")?.focus();
                    void moderate(b, "room:unban");
                  }}
                  className={`${secondaryButton} px-4 text-sm`}
                >
                  Unban<span className="sr-only"> {b.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ConfirmDialog
        target={isMaster ? target : null}
        gone={!!target && !members.some((m) => m.userId === target.userId)}
        onClose={() => setTarget(null)}
        onConfirm={onModerate}
      />
    </section>
  );
}

// The word is the signal; the dot (solid or hollow) only matches it.
function Presence({ online }: { online: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={`size-2.5 shrink-0 rounded-full ${online ? "bg-success" : "border-2 border-ink-soft"}`}
      />
      {online ? "online" : "away"}
    </span>
  );
}
