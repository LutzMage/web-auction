"use client";

import { useActionState, useState } from "react";
import { normalizeRoomCode } from "@/lib/room-code";
import { joinRoom } from "@/server/actions/rooms";
import { primaryButton } from "./button-styles";
import { JoinError } from "./join-error";

// "Join with a code" on the home page. The server cleans the code again; this only saves typing.
export function JoinCodeForm() {
  const [state, formAction, pending] = useActionState(joinRoom, {});
  const [code, setCode] = useState("");

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <label htmlFor="join-code" className="text-base font-semibold">
        Join with a code
      </label>
      <div className="flex gap-3">
        <input
          id="join-code"
          name="code"
          value={code}
          // No maxLength attribute: it would cut "k7q x3m" at 6 raw characters, before spaces are dropped.
          onChange={(e) => setCode(normalizeRoomCode(e.target.value).slice(0, 6))}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          required
          aria-invalid={state.error ? true : undefined}
          aria-describedby="join-code-error"
          className="min-h-11 min-w-0 flex-1 rounded-chip border-2 border-line-strong bg-surface px-3 font-display text-lg font-bold tracking-[0.12em] text-ink"
        />
        <button className={primaryButton} disabled={pending}>
          Join
        </button>
      </div>
      <JoinError id="join-code-error" error={state.error} />
    </form>
  );
}
