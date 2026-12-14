"use client";

import Image from "next/image";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import { primaryButton, primaryButtonBig, secondaryButton } from "@/components/button-styles";

import type { AuctionState, GameResult, GameState, PlayerStatus } from "@/lib/events";
import { familiesWithBonus } from "./game-text";

// What the page knows about us in the game, for the bid box. Null money and status: we aren't in it.
export type Mine = { money: number | null; status: PlayerStatus | null; cards: number } | undefined;

type Running = Extract<AuctionState, { status: "running" }>;

const gameReason: Record<string, string> = {
  not_master: "Only the room master can do that.",
  running: "A game is already running.",
  too_few_players: "Needs 2 players.",
  no_break: "The next card is already on its way.",
  failed: "Couldn't reach the server. Try again.",
};
export const gameErrorText = (e: string) => gameReason[e] ?? gameReason.failed;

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
  game,
  gameOffset,
  me,
  mine,
  isMaster,
  seated,
  pending,
  gameError,
  announcement,
  breakAnnouncement,
  onStartGame,
  onNext,
  onBid,
  onCancel,
}: {
  auction: AuctionState;
  offset: number;
  game: GameState;
  gameOffset: number;
  me: string;
  // Our place in the game, for the bid box. The server still checks every offer.
  mine: Mine;
  isMaster: boolean;
  // Players seated, away ones included: the start needs 2.
  seated: number;
  // Which room master button is waiting for the server.
  pending: "start" | "next" | null;
  gameError: string | null;
  // Polite announcements for screen readers: the turn, offers and the sale; and the break. Never a countdown.
  announcement: string;
  breakAnnouncement: string;
  onStartGame: () => void;
  onNext: () => void;
  // Sends an offer. Resolves to the reason it was refused, or null when accepted.
  onBid: (amount: number) => Promise<string | null>;
  // Takes back the last offer. Resolves to the reason it was refused, or null when it worked.
  onCancel: () => Promise<string | null>;
}) {
  const needsPlayers = seated < 2;
  return (
    <section className="flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6" aria-labelledby="game-heading">
      <h2 id="game-heading" className="font-display text-lg font-semibold">
        Game
      </h2>
      {/* Always mounted, so screen readers announce the text when it appears. */}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <p role="status" className="sr-only">
        {breakAnnouncement}
      </p>
      {game.status === "running" ? (
        <>
          <p className="font-display text-xl font-bold">
            Turn {game.turn} · {game.cardsLeft} {game.cardsLeft === 1 ? "card" : "cards"} left
          </p>
          {auction.status === "running" ? (
            <RunningAuction auction={auction} offset={offset} me={me} mine={mine} isMaster={isMaster} onBid={onBid} onCancel={onCancel} />
          ) : (
            <Break
              sale={auction.status === "sold" ? auction : null}
              breakEndsAt={game.breakEndsAt}
              offset={gameOffset}
              isMaster={isMaster}
              waiting={pending === "next"}
              error={gameError}
              onNext={onNext}
            />
          )}
        </>
      ) : (
        <>
          {game.status === "finished" ? (
            <Results results={game.results} />
          ) : (
            <p className="text-ink-soft">No game running.{isMaster ? " Start one when everyone is here." : " The room master starts it."}</p>
          )}
          {isMaster && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <button
                type="button"
                onClick={onStartGame}
                disabled={needsPlayers || pending === "start"}
                aria-describedby="game-start-hint"
                className={`${primaryButtonBig} w-full sm:w-auto`}
              >
                {pending === "start" ? "Starting…" : "Start game"}
              </button>
              {/* Both messages sit in one status region so the server's refusal is announced. */}
              <p id="game-start-hint" role="status" className="text-sm font-semibold text-ink-soft">
                {needsPlayers ? "Needs 2 players" : null}
                {!needsPlayers && gameError ? <span className="text-danger">{gameError}</span> : null}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// Between turns: the last sale, the seconds until the next card, and Next card for the room master.
function Break({
  sale,
  breakEndsAt,
  offset,
  isMaster,
  waiting,
  error,
  onNext,
}: {
  sale: Extract<AuctionState, { status: "sold" }> | null;
  breakEndsAt: number | null;
  offset: number;
  isMaster: boolean;
  waiting: boolean;
  error: string | null;
  onNext: () => void;
}) {
  // Plain text on purpose: it isn't a live region, so the countdown isn't read out every second.
  const seconds = useSecondsLeft(breakEndsAt ?? 0, offset);
  return (
    <div className="flex flex-col gap-3">
      {sale && (
        <p className="rounded-panel bg-page p-4 font-semibold">
          Sold: {sale.item.name} to {sale.buyer.name} for ${sale.price}
        </p>
      )}
      {breakEndsAt !== null && <p className="font-display text-lg font-semibold">Next card in {seconds} s</p>}
      {isMaster && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button type="button" onClick={onNext} disabled={waiting} className={`${primaryButtonBig} w-full sm:w-auto`}>
            {waiting ? "Starting…" : "Next card"}
          </button>
          <p role="status" className="text-sm font-semibold text-danger">
            {error}
          </p>
        </div>
      )}
    </div>
  );
}

function RunningAuction({
  auction,
  offset,
  me,
  mine,
  isMaster,
  onBid,
  onCancel,
}: {
  auction: Running;
  offset: number;
  me: string;
  mine: Mine;
  isMaster: boolean;
  onBid: (amount: number) => Promise<string | null>;
  onCancel: () => Promise<string | null>;
}) {
  const seconds = useSecondsLeft(auction.endsAt, offset);
  const { item } = auction;
  // Our offer shows at once, as pending. The action resolves with the server's ack and the optimistic value then
  // gives way to the real state, which already arrived as auction:state if the offer was accepted.
  const [sending, startSending] = useTransition();
  const [held, addPending] = useOptimistic(
    { offer: auction.offer, bidderId: auction.bidder?.userId ?? null, bidderName: auction.bidder?.name ?? null },
    (_current, amount: number) => ({ offer: amount, bidderId: me, bidderName: "you" }),
  );
  const [refusal, setRefusal] = useState<string | null>(null);
  const bid = (amount: number) => {
    setRefusal(null);
    startSending(async () => {
      addPending(amount);
      setRefusal(await onBid(amount));
    });
  };
  // Cancel last offer: only the room master, only while the offer was read from the chat. One press, no dialog:
  // the countdown is running. aria-disabled (not disabled) while waiting, so keyboard focus stays on the button.
  const [cancelling, startCancelling] = useTransition();
  const [cancelRefusal, setCancelRefusal] = useState<string | null>(null);
  // Not once the countdown reaches 0 or a read holds the sale: the server refuses it then (no_auction).
  const canCancel = isMaster && auction.offerFrom === "chat" && seconds > 0 && !auction.reading;
  const cancel = () => {
    if (cancelling) return;
    setCancelRefusal(null);
    startCancelling(async () => setCancelRefusal(await onCancel()));
  };
  const cant =
    mine?.status === "done"
      ? `You have ${mine.cards} cards: you're done for this game`
      : mine?.status === "out"
        ? "You can't pay for any card left"
        : mine?.status === "watching" || mine?.money === null
          ? "You joined during a game. You'll play the next one"
          : null;
  // The smallest offer: one more than the current one, or the starting price while nobody has offered.
  const smallest = held.offer === null ? item.startingPrice : held.offer + 1;
  // The countdown ended but the sale waits for messages still being read: the server holds it, so say so instead of 0.
  const reading = auction.reading && seconds === 0;
  const urgent = seconds <= 3 && !reading;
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
          {held.offer === null ? (
            <p className="font-display text-2xl font-bold leading-tight text-ink">No offers yet</p>
          ) : (
            <>
              <p className="font-display text-5xl font-bold leading-none text-brand-strong">${held.offer}</p>
              <p className="mt-1 break-words text-sm font-semibold">
                by {held.bidderName}
                {sending && " · sending…"}
              </p>
            </>
          )}
          {canCancel && (
            <button type="button" onClick={cancel} aria-disabled={cancelling} className={`${secondaryButton} mt-3 px-4 text-sm aria-disabled:opacity-60`}>
              {cancelling ? "Cancelling…" : "Cancel last offer"}
            </button>
          )}
          {/* Always mounted, so a refusal is announced when it appears. */}
          <p role="status" className="mt-2 break-words text-sm font-semibold text-danger empty:hidden">
            {cancelRefusal}
          </p>
        </div>
        {/* Coral is the countdown's color. The last seconds say so in words too. role=timer isn't announced on each tick. */}
        <div className="flex items-center gap-3">
          <div
            role="timer"
            aria-label={reading ? "Reading the last messages" : `${seconds} ${seconds === 1 ? "second" : "seconds"} left`}
            className={`flex size-24 shrink-0 flex-col items-center justify-center rounded-full border-b-[6px] border-coral-ledge bg-coral text-ink ${urgent ? "ring-4 ring-ink motion-safe:animate-pulse" : ""}`}
          >
            <span aria-hidden="true" className="font-display text-4xl font-bold leading-none">
              {reading ? "…" : seconds}
            </span>
            <span aria-hidden="true" className="text-xs font-bold">
              {reading ? "waiting" : seconds === 1 ? "second" : "seconds"}
            </span>
          </div>
          {urgent && <p className="font-display text-lg font-bold text-ink">Hurry, almost over!</p>}
          {/* Always mounted, so screen readers announce it when it appears. */}
          <p role="status" className="min-w-0 break-words font-display text-lg font-bold text-ink empty:hidden">
            {reading ? "Reading the last messages…" : null}
          </p>
        </div>
        {/* Always mounted, so a refusal is announced when it appears. */}
        {/* Each line replaces the bid box: why we can't bid. */}
        {cant ? (
          <p className="rounded-chip bg-lemon p-3 font-semibold text-ink">{cant}</p>
        ) : (
        <BidBox
          smallest={smallest}
          highest={held.bidderId === me}
          sending={sending}
          myMoney={mine?.money ?? undefined}
          refusal={refusal}
          onBid={bid}
        />
        )}
      </div>
    </div>
  );
}

// Bid $X, an amount field with its own Bid button, or the reason neither is offered.
function BidBox({
  smallest,
  highest,
  sending,
  myMoney,
  refusal,
  onBid,
}: {
  smallest: number;
  highest: boolean;
  sending: boolean;
  myMoney: number | undefined;
  refusal: string | null;
  onBid: (amount: number) => void;
}) {
  const [amount, setAmount] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); // Enter in the field lands here too
    const n = Number(amount.trim());
    if (!/^\d+$/.test(amount.trim()) || !Number.isSafeInteger(n) || n < 1) {
      return setFieldError("Write a whole number of dollars, like 150.");
    }
    setFieldError(null);
    setAmount("");
    onBid(n);
  };
  return (
    <div className="flex flex-col gap-3">
      {highest ? (
        <p className="rounded-chip bg-mint p-3 font-semibold text-ink">You have the highest offer</p>
      ) : myMoney !== undefined && myMoney < smallest ? (
        <p className="rounded-chip bg-lemon p-3 font-semibold text-ink">You can&apos;t raise: you have ${myMoney}</p>
      ) : (
        <>
          <button type="button" onClick={() => onBid(smallest)} disabled={sending} className={`${primaryButtonBig} w-full`}>
            Bid ${smallest}
          </button>
          <form onSubmit={submit} noValidate className="flex flex-col gap-1">
            <label htmlFor="bid-amount" className="text-sm font-semibold">
              Or offer another amount
            </label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-display font-bold text-ink-soft">
                  $
                </span>
                <input
                  id="bid-amount"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setFieldError(null);
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  aria-invalid={!!fieldError}
                  aria-describedby={fieldError ? "bid-field-error" : undefined}
                  className="min-h-11 w-full min-w-0 rounded-chip border-2 border-line-strong bg-surface pl-7 pr-3 font-display text-lg font-bold text-ink"
                />
              </div>
              <button type="submit" disabled={sending || !amount.trim()} className={primaryButton}>
                Bid
              </button>
            </div>
            {fieldError && (
              <p id="bid-field-error" className="text-sm font-semibold text-danger">
                {fieldError}
              </p>
            )}
          </form>
        </>
      )}
      <p role="status" className="text-sm font-semibold text-danger">
        {refusal}
      </p>
    </div>
  );
}

// The last game's ranking. A list, not a table, so it wraps at 360px instead of scrolling sideways.
function Results({ results }: { results: GameResult[] }) {
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-display text-xl font-bold">Game over</h3>
      {results.length === 0 ? (
        <p className="text-ink-soft">Not enough players were left to rank.</p>
      ) : (
        <ol aria-label="Results" className="flex flex-col gap-3">
          {results.map((r) => (
            <li key={r.userId} className="flex flex-col gap-1 rounded-2xl bg-surface-soft p-3">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-display text-lg font-bold">{r.place}.</span>
                <span className="min-w-0 break-words font-semibold">{r.name}</span>
                {/* The word, not only the color. Players sharing first place all get it. */}
                {r.place === 1 && <span className="rounded-full bg-lemon px-3 py-1 text-sm font-semibold">Winner</span>}
                <span className="font-display font-bold text-brand-strong">{r.points} pts</span>
              </p>
              <p className="break-words text-sm font-medium text-ink-soft">{familiesWithBonus(r.families)}</p>
              <p className="text-sm font-medium text-ink-soft">${r.money} left</p>
              {r.decidedByMoney && <p className="text-sm font-semibold">Tied on points: more money left decided the order.</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
