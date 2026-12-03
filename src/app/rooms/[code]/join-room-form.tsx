"use client";

import { useActionState } from "react";
import { primaryButtonBig } from "@/components/button-styles";
import { JoinError } from "@/components/join-error";
import { joinRoom } from "@/server/actions/rooms";

// "Join this room" for a signed-in player who opened the room's link. Same action as the home form.
export function JoinRoomForm({ code }: { code: string }) {
  const [state, formAction, pending] = useActionState(joinRoom, {});
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="code" value={code} />
      <button className={primaryButtonBig} disabled={pending}>
        Join this room
      </button>
      <JoinError id="join-room-error" error={state.error} />
    </form>
  );
}
