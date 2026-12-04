import type { ModerationError } from "@/lib/events";

// The sentence for a refused moderation action. Shared by the dialog and the status line.
export const moderationReason = (error: ModerationError, name: string) =>
  ({
    not_master: "You're no longer the room master.",
    no_target: `${name} has already left.`,
    invalid: "Something went wrong. Close this and try again.",
  })[error];
