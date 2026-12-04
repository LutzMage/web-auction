"use client";

import { useEffect, useRef, useState } from "react";
import type { ModerationError, ModerationReply } from "@/lib/events";
import { primaryButton, secondaryButton } from "@/components/button-styles";
import { manageButtonId } from "./manage-menu";

const reason = (error: ModerationError, name: string) =>
  ({
    not_master: "You're no longer the room master.",
    no_target: `${name} has already left.`,
    invalid: "Something went wrong. Close this and try again.",
  })[error];

// Confirms handing the room master role to `target`. Native <dialog> + showModal(): focus stays inside,
// Escape closes it, and the page behind is inert.
export function TransferDialog({
  target,
  gone,
  onClose,
  onConfirm,
}: {
  target: { userId: string; name: string } | null;
  // The target left while the dialog was open: say so instead of letting them confirm.
  gone: boolean;
  onClose: () => void;
  onConfirm: (userId: string) => Promise<ModerationReply>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ModerationError | null>(null);
  const last = useRef(target);
  const handedOver = useRef(false);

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
    // After a hand-over the Manage buttons are about to disappear, and if the player left their button is gone:
    // both fall back to the list heading.
    const back = !handedOver.current && last.current && document.getElementById(manageButtonId(last.current.userId));
    handedOver.current = false;
    (back || document.getElementById("players-heading"))?.focus();
  };

  const confirm = async () => {
    if (!target || pending || gone) return;
    setPending(true);
    const reply = await onConfirm(target.userId);
    if (reply.ok) {
      handedOver.current = true;
      return ref.current?.close();
    }
    setPending(false);
    setError(reply.error);
  };

  const message = target && (gone ? reason("no_target", target.name) : error && reason(error, target.name));

  return (
    <dialog
      ref={ref}
      aria-labelledby="transfer-title"
      onClose={onDialogClose}
      // m-auto: Tailwind's reset zeroes the margin the browser uses to center a dialog.
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-card bg-surface p-5 text-ink shadow-card backdrop:bg-ink/50 sm:p-6"
    >
      {target && (
        <div className="flex flex-col gap-4">
          <h2 id="transfer-title" className="font-display text-xl font-bold">
            Make {target.name} room master?
          </h2>
          <p className="text-ink-soft">You&apos;ll lose the room master tools.</p>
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
              {pending ? "Handing over…" : "Confirm"}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
