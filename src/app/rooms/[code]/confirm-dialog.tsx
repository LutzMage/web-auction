"use client";

import { useEffect, useRef, useState } from "react";
import type { ModerationError, ModerationReply } from "@/lib/events";
import { primaryButton, secondaryButton } from "@/components/button-styles";
import { manageButtonId } from "./manage-menu";
import { moderationReason } from "./moderation-reason";

// What each confirmation says and sends. Adding an action is one entry here.
export const ACTIONS = {
  transfer: {
    event: "room:transfer",
    title: (name: string) => `Make ${name} room master?`,
    body: () => "You'll lose the room master tools.",
    confirm: "Confirm",
    pending: "Handing over…",
  },
  ban: {
    event: "room:ban",
    title: (name: string) => `Ban ${name}?`,
    // "their", not she or he: guests never say which they use.
    body: (name: string) => `${name} loses their seat and can't join again until you unban them.`,
    confirm: "Ban",
    pending: "Banning…",
  },
} as const;

export type ConfirmTarget = { action: keyof typeof ACTIONS; userId: string; name: string };

// Confirms a room master action on `target`. Native <dialog> + showModal(): focus stays inside,
// Escape closes it, and the page behind is inert.
export function ConfirmDialog({
  target,
  gone,
  onClose,
  onConfirm,
}: {
  target: ConfirmTarget | null;
  // The target left while the dialog was open: say so instead of letting them confirm.
  gone: boolean;
  onClose: () => void;
  onConfirm: (event: (typeof ACTIONS)[ConfirmTarget["action"]]["event"], userId: string) => Promise<ModerationReply>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ModerationError | null>(null);
  const last = useRef(target);
  const succeeded = useRef(false);

  // The dialog opens when a target is chosen. Every way out (Escape, Cancel, success) calls dialog.close(),
  // and the "close" event below does the cleanup, so there is one exit path.
  useEffect(() => {
    const d = ref.current;
    if (!target) return d?.close(); // e.g. we lost the room master role while it was open
    last.current = target;
    if (!d?.open) d?.showModal();
  }, [target]);

  const onDialogClose = () => {
    setPending(false);
    setError(null);
    onClose();
    // Our own focus call wins over the browser's restore, which would point at the menu item (already hidden).
    // After a success the player's Manage button is gone or about to go (hand-over, ban), and if the player left
    // it is gone too: all fall back to the list heading.
    const back = !succeeded.current && last.current && document.getElementById(manageButtonId(last.current.userId));
    succeeded.current = false;
    (back || document.getElementById("players-heading"))?.focus();
  };

  const confirm = async () => {
    if (!target || pending || gone) return;
    setPending(true);
    const reply = await onConfirm(ACTIONS[target.action].event, target.userId);
    if (reply.ok) {
      succeeded.current = true;
      return ref.current?.close();
    }
    setPending(false);
    setError(reply.error);
  };

  const text = target && ACTIONS[target.action];
  const message = target && (gone ? moderationReason("no_target", target.name) : error && moderationReason(error, target.name));

  return (
    <dialog
      ref={ref}
      aria-labelledby="confirm-title"
      onClose={onDialogClose}
      // m-auto: Tailwind's reset zeroes the margin the browser uses to center a dialog.
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-card bg-surface p-5 text-ink shadow-card backdrop:bg-ink/50 sm:p-6"
    >
      {target && text && (
        <div className="flex flex-col gap-4">
          <h2 id="confirm-title" className="font-display text-xl font-bold">
            {text.title(target.name)}
          </h2>
          <p className="text-ink-soft">{text.body(target.name)}</p>
          {message && (
            <p role="alert" className="rounded-chip bg-danger-soft p-3 text-sm font-semibold text-danger">
              {message}
            </p>
          )}
          {/* Cancel comes first, so it takes the initial focus: the safe answer is the default one. */}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" onClick={() => ref.current?.close()} className={secondaryButton}>
              Cancel
            </button>
            {/* aria-disabled, not disabled: a disabled button would drop focus to <body> mid-request. */}
            <button
              type="button"
              onClick={confirm}
              aria-disabled={pending || gone}
              className={`${primaryButton} aria-disabled:opacity-60`}
            >
              {pending ? text.pending : text.confirm}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
