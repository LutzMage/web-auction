"use client";

import { useLayoutEffect, useRef, useState } from "react";
import {
  type ChatMessage,
  type ChatSendError,
  MESSAGE_MAX_LENGTH,
} from "@/lib/events";
import { secondaryButton, primaryButton } from "@/components/button-styles";
import { time } from "./clock";
import { SEAT_BG, type ListedMember } from "./players-panel";

// A message of ours the server hasn't confirmed. "queued" waits for the connection, "sending" waits for the ack.
export type Outgoing = {
  localId: number;
  body: string;
  state: "queued" | "sending" | "failed";
  error?: ChatSendError | "dropped";
};

const BID_HELP = "Write /bid and an amount, like /bid 150";

const REASONS = {
  invalid: "Too long: a message can have up to 500 characters.",
  rate_limited: "You're sending too fast. Wait a few seconds, then retry.",
  no_seat: "You no longer have a seat in this room.",
  muted: "You're muted.",
  dropped:
    "The connection dropped, so we can't tell if it arrived. Check the chat before you retry.",
};

export function ChatPanel({
  members,
  messages,
  outbox,
  me,
  reconnecting,
  mutedUntil,
  onSend,
  onRetry,
  onBid,
}: {
  members: ListedMember[];
  messages: ChatMessage[];
  outbox: Outgoing[];
  me: string;
  reconnecting: boolean;
  // The end of our active mute, or null. The page has already checked it against the clock.
  mutedUntil: string | null;
  onSend: (body: string) => void;
  onRetry: (localId: number) => void;
  // A /bid line goes here, never to the chat. Resolves to the reason it was refused, or null.
  onBid: (amount: number) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState("");
  const [tooLong, setTooLong] = useState(false);
  // The answer to the last /bid line, shown under the box the way chat errors are.
  const [bidNote, setBidNote] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const input = useRef<HTMLInputElement>(null);
  // Whether the player is at the bottom. Reading older messages turns it off, so new ones don't pull the list away.
  const following = useRef(true);

  useLayoutEffect(() => {
    const el = list.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [messages, outbox]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body) return;
    // Refused out loud, keeping the text so nothing is lost or cut off silently.
    // "/bid 150" is an offer, not a message: nobody sees it in the chat. "/bid" alone or with junk only explains itself.
    if (/^\/bid(\s|$)/i.test(body)) {
      const m = /^\/bid\s+(\d+)$/i.exec(body);
      const amount = m ? Number(m[1]) : NaN;
      setDraft("");
      if (!Number.isSafeInteger(amount) || amount < 1) return setBidNote(BID_HELP);
      setBidNote(null);
      void onBid(amount).then(setBidNote);
      return;
    }
    if (body.length > MESSAGE_MAX_LENGTH) return setTooLong(true);
    following.current = true; // your own message always scrolls into view
    onSend(body);
    setDraft("");
  };

  const seatColor = (userId: string) => {
    const i = members.findIndex((m) => m.userId === userId);
    return i < 0 ? "bg-surface-soft" : SEAT_BG[i % 6];
  };
  const empty = messages.length === 0 && outbox.length === 0;

  return (
    <section
      className="flex flex-col gap-3 rounded-card bg-surface p-5 shadow-card sm:p-6"
      aria-labelledby="chat-heading"
    >
      <h2 id="chat-heading" className="font-display text-lg font-semibold">
        Chat
      </h2>
      {empty && <p className="text-ink-soft">No messages yet. Say hello!</p>}
      {/* The list scrolls, not the page, and is focusable so keyboard users can scroll it. role="log" announces additions politely. */}
      <ol
        ref={list}
        role="log"
        aria-label="Chat messages"
        tabIndex={empty ? -1 : 0}
        // Focus on its own doesn't honor scroll-padding for an element already on screen, so ask for it:
        // this scrolls a focused Retry button clear of the sticky form (see scroll-padding in globals.css).
        onFocus={(e) => e.target.scrollIntoView({ block: "nearest" })}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}
        className={`flex flex-col gap-3 overflow-y-auto rounded-chip ${empty ? "sr-only" : "h-[min(24rem,50dvh)]"}`}
      >
        {messages.map((m) =>
          m.from === "auction_master" ? (
            <MasterLine key={m.id} name={m.name} at={time(m.sentAt)} body={m.body} />
          ) : (
            <Bubble
              key={m.id}
              mine={m.userId === me}
              name={m.name}
              color={seatColor(m.userId)}
              at={time(m.sentAt)}
              body={m.body}
            />
          ),
        )}
        {outbox.map((m) => (
          <Bubble
            key={`local-${m.localId}`}
            mine
            name="You"
            color=""
            body={m.body}
            status={
              m.state === "failed" ? (
                <>
                  <p className="text-sm font-semibold text-danger">
                    Not sent. {REASONS[m.error ?? "dropped"]}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onRetry(m.localId);
                      input.current?.focus(); // the Retry button is about to disappear; don't drop focus to <body>
                    }}
                    className={`${secondaryButton} px-4 text-sm`}
                  >
                    Retry
                    <span className="sr-only">
                      {" "}
                      sending “{m.body.slice(0, 40)}”
                    </span>
                  </button>
                </>
              ) : (
                <p className="text-xs font-semibold text-ink-soft">
                  {reconnecting ? "Waiting to reconnect…" : "Sending…"}
                </p>
              )
            }
            failed={m.state === "failed"}
          />
        ))}
      </ol>
      {/* Always mounted, so screen readers announce the text when it appears. */}
      <div role="status">
        {mutedUntil && (
          <p className="rounded-chip bg-bubblegum p-3 font-semibold text-ink">You&apos;re muted until {time(mutedUntil)}</p>
        )}
      </div>
      {/* Sticky so the box stays reachable at the bottom of a phone screen while the page scrolls. The draft
          lives in this component's state, so what was typed is still there when the box comes back. */}
      {!mutedUntil && <form
        onSubmit={submit}
        className="sticky bottom-0 -mx-1 flex flex-col gap-2 bg-surface px-1 pt-2"
      >
        <div className="flex gap-2">
          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <input
            id="chat-input"
            ref={input}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setTooLong(false);
              setBidNote(null);
            }}
            autoComplete="off"
            aria-invalid={tooLong}
            aria-describedby={tooLong ? "chat-error" : undefined}
            placeholder="Write a message"
            className="min-h-11 min-w-0 flex-1 rounded-chip border-2 border-line-strong bg-surface px-3 text-base text-ink placeholder:text-ink-soft"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            className={primaryButton}
          >
            Send
          </button>
        </div>
        {/* Always mounted, so screen readers announce the answer when it appears. */}
        <p role="status" className="text-sm font-semibold text-danger">
          {bidNote}
        </p>
        {tooLong && (
          <p
            id="chat-error"
            role="alert"
            className="text-sm font-semibold text-danger"
          >
            Too long: {draft.trim().length} of {MESSAGE_MAX_LENGTH} characters.
            Shorten it to send.
          </p>
        )}
      </form>}
    </section>
  );
}

// A line from the auction master: its own bubble (brand-soft, with the pointed corner), a gavel, and the name as text,
// so the difference isn't color alone. It has no author, so none of a player's message actions apply. It sits in the
// same log as the players' messages, so screen readers hear it the same way.
function MasterLine({ name, at, body }: { name: string; at: string; body: string }) {
  return (
    <li className="flex min-w-0 flex-col items-start gap-1">
      <p className="flex items-center gap-1.5 text-xs font-bold text-brand-deep">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 13l-8.5 8.5a2.1 2.1 0 0 1-3-3L11 10M16 16l6-6M8 8l6-6M9 7l8 8M21 11l-8-8" />
        </svg>
        <span>{name}</span>
        <time>{at}</time>
      </p>
      {/* Plain text, wrapped like a player's: a long line widens nothing. */}
      <p className="max-w-[90%] whitespace-pre-wrap rounded-[18px_18px_18px_6px] bg-brand-soft px-3 py-2 text-sm text-ink [overflow-wrap:anywhere]">{body}</p>
    </li>
  );
}

function Bubble({
  mine,
  name,
  color,
  at,
  body,
  status,
  failed,
}: {
  mine: boolean;
  name: string;
  color: string;
  at?: string;
  body: string;
  status?: React.ReactNode;
  failed?: boolean;
}) {
  return (
    <li
      className={`flex min-w-0 flex-col gap-1 ${mine ? "items-end" : "items-start"}`}
    >
      <p className="flex items-center gap-2 text-xs font-bold">
        {mine ? (
          <span>You</span>
        ) : (
          <span className={`rounded-full px-2 py-0.5 text-ink ${color}`}>
            {name}
          </span>
        )}
        {at && <time className="font-bold text-ink-soft">{at}</time>}
      </p>
      {/* Plain text only: React escapes it. [overflow-wrap:anywhere] breaks a 500-letter word instead of widening the page. */}
      <p
        className={`max-w-[90%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm [overflow-wrap:anywhere] ${
          failed
            ? "bg-danger-soft text-ink"
            : mine
              ? "bg-sky text-ink"
              : "bg-surface-soft text-ink"
        } ${status && !failed ? "opacity-70" : ""}`}
      >
        {body}
      </p>
      {status}
    </li>
  );
}
