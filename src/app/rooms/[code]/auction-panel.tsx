"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { primaryButtonBig } from "@/components/button-styles";

import type { AuctionState } from "@/lib/events";

type Running = Extract<AuctionState, { status: "running" }>;

const startReason: Record<string, string> = {
  not_master: "Only the room master can start an auction.",
  running: "An auction is already running.",
  too_few_players: "Needs 2 players.",
  no_items: "No items left.",
  nobody_can_pay: "Nobody can pay for an item.",
  failed: "Couldn't start the auction. Try again.",
};
export const startErrorText = (e: string) => startReason[e] ?? startReason.failed;

// Whole seconds left, redrawn about 4 times a second. offset = serverNow - Date.now(), measured when the state arrived,
// so a page with a wrong clock still shows the server's seconds.
// Rounded up, so the badge shows 1 until the very end and never 0 while the auction still runs.
function useSecondsLeft(endsAt: number, offset: number) {
  const left = () => Math.max(0, Math.ceil((endsAt - (Date.now() + offset)) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const tick = () => setSeconds(left());
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- left() only reads these two
  }, [endsAt, offset]);
  return seconds;
}

export function AuctionPanel({
  auction,
  offset,
  isMaster,
  seated,
  starting,
  startError,
  announcement,
  onStart,
}: {
  auction: AuctionState;
  offset: number;
  isMaster: boolean;
  // Players seated, away ones included: the start needs 2.
  seated: number;
  starting: boolean;
  startError: string | null;
  // A polite announcement for screen readers: the opening and the sale, never the countdown.
  announcement: string;
  onStart: () => void;
}) {
  const needsPlayers = seated < 2;
  return (
    <section className="flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6" aria-labelledby="auction-heading">
      <h2 id="auction-heading" className="font-display text-lg font-semibold">
        Auction
      </h2>
      {/* Always mounted, so screen readers announce the text when it appears. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {auction.status === "running" ? (
        <RunningAuction auction={auction} offset={offset} />
      ) : (
        <>
          {auction.status === "sold" ? (
            <p className="rounded-panel bg-page p-4 font-semibold">
              Sold: {auction.item.name} to {auction.buyer.name} for ${auction.price}
            </p>
          ) : (
            <p className="text-ink-soft">No auction yet.{isMaster ? " Start one when everyone is here." : " The room master starts it."}</p>
          )}
          {isMaster && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <button
                type="button"
                onClick={onStart}
                disabled={needsPlayers || starting}
                aria-describedby="auction-start-hint"
                className={`${primaryButtonBig} w-full sm:w-auto`}
              >
                {starting ? "Starting…" : "Start auction"}
              </button>
              {/* Both messages sit in one status region so the server's refusal is announced. */}
              <p id="auction-start-hint" role="status" className="text-sm font-semibold text-ink-soft">
                {needsPlayers ? "Needs 2 players" : null}
                {!needsPlayers && startError ? <span className="text-danger">{startError}</span> : null}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function RunningAuction({ auction, offset }: { auction: Running; offset: number }) {
  const seconds = useSecondsLeft(auction.endsAt, offset);
  const { item } = auction;
  const urgent = seconds <= 3;
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
      {/* The art is decorative: the name next to it is the content. 360x504 files, shown at half size. */}
      <div className="mx-auto shrink-0 -rotate-[4deg] rounded-panel bg-lemon p-2 motion-reduce:rotate-0 sm:mx-0">
        {/* unoptimized: the files are already 2x WebP (~28 KB), and the first-view optimizer delay left the tile empty. */}
        <Image src={`/items/${item.id}.webp`} alt="" width={180} height={252} unoptimized className="h-auto w-36 sm:w-[180px]" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div>
          <h3 className="break-words font-display text-2xl font-bold">{item.name}</h3>
          <p className="text-sm font-medium text-ink-soft">
            {item.family} · starts at ${item.startingPrice}
          </p>
        </div>
        {/* Stays for the whole auction, so everyone knows who buys if bidding stops. */}
        <p className="w-fit max-w-full break-words rounded-full bg-sky px-3 py-1 text-sm font-semibold">
          {auction.marked.name} is marked: if nobody offers, {auction.marked.name} buys at ${item.startingPrice}
        </p>
        <div className="rounded-panel bg-page p-4">
          <p className="text-sm font-medium text-ink-soft">Current offer</p>
          {auction.offer === null || auction.bidder === null ? (
            <p className="font-display text-2xl font-bold leading-tight text-ink">No offers yet</p>
          ) : (
            <>
              <p className="font-display text-5xl font-bold leading-none text-brand-strong">${auction.offer}</p>
              <p className="mt-1 break-words text-sm font-semibold">by {auction.bidder.name}</p>
            </>
          )}
        </div>
        {/* Coral is the countdown's color. The last seconds say so in words too. role=timer isn't announced on each tick. */}
        <div className="flex items-center gap-3">
          <div
            role="timer"
            aria-label={`${seconds} ${seconds === 1 ? "second" : "seconds"} left`}
            className={`flex size-24 shrink-0 flex-col items-center justify-center rounded-full border-b-[6px] border-coral-ledge bg-coral text-ink ${urgent ? "ring-4 ring-ink motion-safe:animate-pulse" : ""}`}
          >
            <span aria-hidden="true" className="font-display text-4xl font-bold leading-none">
              {seconds}
            </span>
            <span aria-hidden="true" className="text-xs font-bold">
              {seconds === 1 ? "second" : "seconds"}
            </span>
          </div>
          {urgent && <p className="font-display text-lg font-bold text-ink">Hurry, almost over!</p>}
        </div>
        {/* Phase 3: the bid box goes here. */}
      </div>
    </div>
  );
}
