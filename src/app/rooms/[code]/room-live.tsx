"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AuctionState, BannedPlayer, ChatMessage, GameState, Member, ModerationReply } from "@/lib/events";
import { socket } from "@/lib/socket";
import { AuctionPanel, gameErrorText } from "./auction-panel";
import { BID_TIMEOUT, bidReason } from "./bid-reason";
import { ChatPanel, type Outgoing } from "./chat-panel";
import { useClockAt, isMuted } from "./clock";
import { gameOverLine } from "./game-text";
import { useCall } from "./use-call";
import { PlayersPanel, type ListedMember, type ModerationEvent } from "./players-panel";

// Newest last, in the server's order (id), one copy per id. Arrival order and duplicates don't matter.
const merge = (list: ChatMessage[], m: ChatMessage) =>
  list.some((x) => x.id === m.id)
    ? list
    : [...list, m].sort((a, b) => a.id - b.id);

// The auction as the server last said it, and how far the server's clock is from ours at that moment.
type Held = { state: AuctionState; offset: number };
const hold = (state: AuctionState): Held => ({
  state,
  offset: state.status === "running" ? state.serverNow - Date.now() : 0,
});

// The game, the same way: a break's end is counted down with this offset.
type HeldGame = { state: GameState; offset: number };
const holdGame = (state: GameState): HeldGame => ({
  state,
  offset: state.status === "running" ? state.serverNow - Date.now() : 0,
});

// What the bid box needs to know about us. A player who holds no card yet has families: [] (null: not in the game).
const mineOf = (m: ListedMember | undefined) =>
  m && { money: m.money, status: m.status, cards: m.families?.reduce((n, f) => n + f.count, 0) ?? 0 };

// Owns the socket for the room page: members and chat share one connection and one snapshot.
export function RoomLive({
  live,
  code,
  me,
  initialMembers,
}: {
  live: boolean;
  code: string;
  me: string;
  initialMembers: ListedMember[];
}) {
  const router = useRouter();
  const [members, setMembers] = useState<ListedMember[]>(initialMembers);
  // Banned players. Only the room master's page shows them.
  const [bans, setBans] = useState<BannedPlayer[]>([]);
  // Confirmed messages. Every snapshot replaces them.
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Our own messages the server hasn't confirmed. They survive snapshots.
  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const [auction, setAuction] = useState<Held>({ state: { status: "none" }, offset: 0 });
  const [game, setGame] = useState<HeldGame>({ state: { status: "none" }, offset: 0 });
  // For the polite live regions: the turn's start, offers and the sale, and the break. Never a countdown.
  const [announcement, setAnnouncement] = useState("");
  const [breakAnnouncement, setBreakAnnouncement] = useState("");
  // Start game and Next card: waiting for the ack, and why the server refused.
  const [pending, setPending] = useState<"start" | "next" | null>(null);
  const [gameError, setGameError] = useState<string | null>(null);
  // True from a lost connection until the fresh snapshot arrives.
  const [reconnecting, setReconnecting] = useState(false);

  // The ref is the source of truth so socket callbacks never read a stale list; the state only renders it.
  const outboxRef = useRef<Outgoing[]>([]);
  const nextLocalId = useRef(0);
  // Sends wait for the snapshot, so they go out in order after a fresh room:enter and never ahead of the snapshot that replaces the list.
  const entered = useRef(false);
  // This page load's call id, made once and kept across reconnects. "fresh" is true until the first successful entry:
  // the server gives the call to the newest page load. (Server rendering makes its own id and never uses it.)
  const [callId] = useState(() => crypto.randomUUID());
  const everEntered = useRef(false);
  // Goes up on every successful entry, so the call reports its camera and microphone again after a reconnect.
  const [entries, setEntries] = useState(0);

  // True once the role moves to us while we're on the page. Not on first load: then we already knew.
  // Adjusted during render (React's pattern for state that follows other state), not in an effect.
  const isMaster = members.some((m) => m.userId === me && m.isMaster);
  const [wasMaster, setWasMaster] = useState(isMaster);
  const [promoted, setPromoted] = useState(false);
  if (isMaster !== wasMaster) {
    setWasMaster(isMaster);
    setPromoted(isMaster);
  }

  const moderate = useCallback(
    (event: ModerationEvent, userId: string) =>
      new Promise<ModerationReply>((resolve) => socket.emit(event, { userId }, resolve)),
    [],
  );

  // Re-renders once when the next mute ends, so tags and the message box come back by themselves.
  const now = useClockAt(members.map((m) => m.mutedUntil));
  const myMute = members.find((m) => m.userId === me)?.mutedUntil;

  // The latest auction and game, for socket callbacks that must not read stale ones. Set in the handlers, not in render.
  const auctionRef = useRef(auction);
  const gameRef = useRef(game);
  // The auction whose turn start was last announced, so each turn is announced once and a snapshot not at all.
  const announcedStart = useRef<string | null>(null);
  const applyAuction = useCallback((state: AuctionState) => {
    auctionRef.current = hold(state);
    setAuction(auctionRef.current);
  }, []);
  const applyGame = useCallback((state: GameState) => {
    gameRef.current = holdGame(state);
    setGame(gameRef.current);
  }, []);
  // "Turn 4: Wolf Tracker is up at $100. Ana is marked" once both the game and the auction say a turn began.
  // The two events can arrive in either order, so each handler asks again.
  const announceTurn = useCallback(() => {
    const a = auctionRef.current.state;
    const g = gameRef.current.state;
    if (a.status !== "running" || a.offer !== null || g.status !== "running" || g.breakEndsAt !== null) return;
    if (announcedStart.current === a.id) return;
    announcedStart.current = a.id;
    setAnnouncement(`Turn ${g.turn}: ${a.item.name} is up at $${a.item.startingPrice}. ${a.marked.name} is marked`);
  }, []);

  // Resolves to the reason the offer was refused, or null when accepted. Like the start, a timeout is safe:
  // an offer that did land and is sent again is refused as too low or highest, never taken twice.
  const bid = useCallback(
    (amount: number) =>
      new Promise<string | null>((resolve) =>
        socket.timeout(5000).emit("auction:bid", { amount }, (err, reply) => {
          if (err) return resolve(BID_TIMEOUT);
          const { state } = auctionRef.current;
          const held = state.status === "running" && state.offer !== null && state.bidder ? { offer: state.offer, name: state.bidder.name } : null;
          resolve(bidReason(reply, held));
        }),
      ),
    [],
  );

  // Unlike an offer, a cancel sent twice walks back two offers, so a timeout isn't retried: the text tells the room master
  // to look at the offer first.
  const cancelOffer = useCallback(
    () =>
      new Promise<string | null>((resolve) =>
        socket.timeout(5000).emit("auction:cancel", (err, reply) => {
          if (err) return resolve("Couldn't confirm it. Check the current offer before you press again.");
          if (reply.ok) return resolve(null);
          resolve(
            reply.error === "not_master"
              ? "Only the room master can cancel an offer."
              : reply.error === "no_auction"
                ? "There's no auction running."
                : "That offer didn't come from the chat, so it can't be cancelled here.",
          );
        }),
      ),
    [],
  );

  // A timeout is safe for both: a start sent twice gets "running", and a second Next card gets "no_break".
  const startGame = useCallback(() => {
    setPending("start");
    setGameError(null);
    socket.timeout(5000).emit("game:start", (err, reply) => {
      setPending(null);
      if (err) setGameError(gameErrorText("failed"));
      else if (!reply.ok) setGameError(gameErrorText(reply.error));
    });
  }, []);

  const nextCard = useCallback(() => {
    setPending("next");
    setGameError(null);
    socket.timeout(5000).emit("game:next", (err, reply) => {
      setPending(null);
      if (err) setGameError(gameErrorText("failed"));
      else if (!reply.ok) setGameError(gameErrorText(reply.error));
    });
  }, []);

  const updateOutbox = useCallback((fn: (box: Outgoing[]) => Outgoing[]) => {
    outboxRef.current = fn(outboxRef.current);
    setOutbox(outboxRef.current);
  }, []);

  const patch = useCallback(
    (localId: number, changes: Partial<Outgoing>) =>
      updateOutbox((box) =>
        box.map((m) => (m.localId === localId ? { ...m, ...changes } : m)),
      ),
    [updateOutbox],
  );

  const transmit = useCallback(
    (m: Outgoing) => {
      patch(m.localId, { state: "sending", error: undefined });
      // No ack timeout on purpose: a timeout plus a retry would deliver the message twice.
      socket.emit("chat:send", { body: m.body }, (reply) => {
        if (reply.ok) {
          setMessages((list) => merge(list, reply.message));
          updateOutbox((box) => box.filter((x) => x.localId !== m.localId));
          return;
        }
        patch(m.localId, { state: "failed", error: reply.error });
        if (reply.error === "no_seat") router.refresh(); // the server-rendered page knows how to show it
      });
    },
    [patch, updateOutbox, router],
  );

  const flush = useCallback(() => {
    if (!entered.current) return;
    outboxRef.current.filter((m) => m.state === "queued").forEach(transmit);
  }, [transmit]);

  const send = useCallback(
    (body: string) => {
      updateOutbox((box) => [
        ...box,
        { localId: nextLocalId.current++, body, state: "queued" },
      ]);
      flush();
    },
    [updateOutbox, flush],
  );

  const retry = useCallback(
    (localId: number) => {
      patch(localId, { state: "queued", error: undefined });
      flush();
    },
    [patch, flush],
  );

  useEffect(() => {
    if (!live) return;
    // On every (re)connect the snapshot replaces our state: simpler and safer than replaying missed events.
    const enter = () =>
      socket.emit("room:enter", { code, callId, fresh: !everEntered.current }, (reply) => {
        if (reply.ok) {
          entered.current = true;
          everEntered.current = true;
          setEntries((n) => n + 1);
          setMembers(reply.snapshot.members);
          setBans(reply.snapshot.bans);
          applyAuction(reply.snapshot.auction);
          applyGame(reply.snapshot.game);
          // What a snapshot shows isn't news: announce only what happens after it.
          if (reply.snapshot.auction.status === "running") announcedStart.current = reply.snapshot.auction.id;
          // A chat:message can arrive just before this reply: keep what is newer than the snapshot.
          const { messages } = reply.snapshot;
          const last = messages.at(-1)?.id ?? 0;
          setMessages((held) =>
            held.filter((m) => m.id > last).reduce(merge, messages),
          );
          setReconnecting(false);
          flush(); // messages written while offline go out now, in the order they were written
        } else {
          // no_seat, closed or not_found: the server-rendered page knows how to show each of them.
          router.refresh();
        }
      });
    const onMembers = ({ members, bans }: { members: Member[]; bans: BannedPlayer[] }) => {
      setMembers(members);
      setBans(bans);
      // Our seat was freed while we were connected (the grace ran out): let the server render the new state.
      if (!members.some((m) => m.userId === me)) router.refresh();
    };
    const onAuction = (state: AuctionState) => {
      applyAuction(state);
      setGameError(null);
      if (state.status === "running" && state.offer !== null && state.bidder) setAnnouncement(`${state.bidder.name} offers $${state.offer}`);
      if (state.status === "sold") setAnnouncement(`${state.item.name} sold to ${state.buyer.name} for $${state.price}`);
      announceTurn();
    };
    const onGame = (state: GameState) => {
      applyGame(state);
      setGameError(null);
      if (state.status === "running" && state.breakEndsAt !== null) {
        setBreakAnnouncement(`Next card in ${Math.max(0, Math.round((state.breakEndsAt - state.serverNow) / 1000))} seconds`);
      }
      // The game over line goes to the second region, so the sale announced just before it isn't replaced.
      if (state.status === "finished") setBreakAnnouncement(gameOverLine(state.results));
      announceTurn();
    };
    const onMessage = (m: ChatMessage) => setMessages((list) => merge(list, m));
    const onDisconnect = () => {
      entered.current = false;
      setReconnecting(true);
      // The ack of a message already on the wire is lost with the connection, so we can't know if it arrived.
      // Waiting would leave it pending forever; ask the player instead, and the fresh snapshot shows the truth.
      updateOutbox((box) =>
        box.map((m) =>
          m.state === "sending"
            ? { ...m, state: "failed", error: "dropped" }
            : m,
        ),
      );
    };

    socket
      .on("connect", enter)
      .on("disconnect", onDisconnect)
      .on("room:members", onMembers)
      .on("auction:state", onAuction)
      .on("game:state", onGame)
      .on("chat:message", onMessage);

    if (socket.connected) enter();
    else socket.connect();

    return () => {
      socket
        .off("connect", enter)
        .off("disconnect", onDisconnect)
        .off("room:members", onMembers)
        .off("auction:state", onAuction)
        .off("game:state", onGame)
        .off("chat:message", onMessage);
      entered.current = false;
      // Leaving the page ends presence: the server counts a player online only while a socket is in the room.
      socket.disconnect();
    };
  }, [live, code, me, callId, router, flush, updateOutbox, applyAuction, applyGame, announceTurn]);

  const call = useCall({ me, callId, members, entries, now });

  // Grid areas, without moving markup: stacked, the order is the game, the players, then the chat, so faces stay near the
  // auction on a phone. From 860px up the game and the chat share the first row at 3 : 2, and the players take the full
  // width below. A visitor who isn't seated gets only the players, across the full width.
  return (
    <div className="grid grid-cols-1 gap-4 min-[860px]:grid-cols-5">
      {/* Only seated players join the socket room, so only they get the auction and a chat. */}
      {live && (
        <div className="min-w-0 min-[860px]:col-span-3 min-[860px]:row-start-1">
          <AuctionPanel
            auction={auction.state}
            offset={auction.offset}
            me={me}
            mine={mineOf(members.find((m) => m.userId === me))}
            isMaster={isMaster}
            seated={members.length}
            game={game.state}
            gameOffset={game.offset}
            pending={pending}
            gameError={gameError}
            announcement={announcement}
            breakAnnouncement={breakAnnouncement}
            onStartGame={startGame}
            onNext={nextCard}
            onBid={bid}
            onCancel={cancelOffer}
          />
        </div>
      )}
      <div className="min-w-0 min-[860px]:col-span-5 min-[860px]:row-start-2">
        <PlayersPanel
          members={members}
          bans={bans}
          me={me}
          markedId={auction.state.status === "running" ? auction.state.marked.userId : null}
          reconnecting={reconnecting}
          notice={promoted ? "You're now the room master" : undefined}
          call={live ? call : undefined}
          now={now}
          onModerate={moderate}
        />
      </div>
      {live && (
        <div className="min-w-0 min-[860px]:col-span-2 min-[860px]:col-start-4 min-[860px]:row-start-1">
          <ChatPanel
            members={members}
            messages={messages}
            outbox={outbox}
            me={me}
            reconnecting={reconnecting}
            mutedUntil={isMuted(myMute, now) ? myMute! : null}
            onSend={send}
            onBid={bid}
            onRetry={retry}
          />
        </div>
      )}
    </div>
  );
}
