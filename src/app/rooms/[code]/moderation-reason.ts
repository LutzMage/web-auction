import type { ModerationError } from "@/lib/events";

// The sentence for a refused moderation action. Shared by the dialog and the status line.
// For unban, "no target" means the player isn't banned (anymore), not that they left.
export const moderationReason = (error: ModerationError, name: string, unban = false) =>
  ({
    not_master: "You're no longer the room master.",
    no_target: unban ? `${name} is no longer banned.` : `${name} has already left.`,
    invalid: "Something went wrong. Close this and try again.",
  })[error];
