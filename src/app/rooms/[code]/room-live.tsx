"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BannedPlayer, ChatMessage, Member, ModerationReply } from "@/lib/events";
import { socket } from "@/lib/socket";
import { ChatPanel, type Outgoing } from "./chat-panel";
import { useClockAt, isMuted } from "./clock";
import { MemberList, type ListedMember, type ModerationEvent } from "./member-list";

// Newest last, in the server's order (id), one copy per id. Arrival order and duplicates don't matter.
const merge = (list: ChatMessage[], m: ChatMessage) =>
  list.some((x) => x.id === m.id)
    ? list
    : [...list, m].sort((a, b) => a.id - b.id);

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
  // True from a lost connection until the fresh snapshot arrives.
  const [reconnecting, setReconnecting] = useState(false);

  // The ref is the source of truth so socket callbacks never read a stale list; the state only renders it.
  const outboxRef = useRef<Outgoing[]>([]);
  const nextLocalId = useRef(0);
  // Sends wait for the snapshot, so they go out in order after a fresh room:enter and never ahead of the snapshot that replaces the list.
  const entered = useRef(false);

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
      socket.emit("room:enter", { code }, (reply) => {
        if (reply.ok) {
          entered.current = true;
          setMembers(reply.snapshot.members);
          setBans(reply.snapshot.bans);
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
      .on("chat:message", onMessage);

    if (socket.connected) enter();
    else socket.connect();

    return () => {
      socket
        .off("connect", enter)
        .off("disconnect", onDisconnect)
        .off("room:members", onMembers)
        .off("chat:message", onMessage);
      entered.current = false;
      // Leaving the page ends presence: the server counts a player online only while a socket is in the room.
      socket.disconnect();
    };
  }, [live, code, me, router, flush, updateOutbox]);

  return (
    <>
      <MemberList
        members={members}
        bans={bans}
        me={me}
        reconnecting={reconnecting}
        notice={promoted ? "You're now the room master" : undefined}
        now={now}
        onModerate={moderate}
      />
      {/* Only seated players join the socket room, so only they get a chat. */}
      {live && (
        <ChatPanel
          members={members}
          messages={messages}
          outbox={outbox}
          me={me}
          reconnecting={reconnecting}
          mutedUntil={isMuted(myMute, now) ? myMute! : null}
          onSend={send}
          onRetry={retry}
        />
      )}
    </>
  );
}
