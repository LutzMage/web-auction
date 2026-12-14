import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { auth, signIn } from "@/auth";
import { primaryButton, secondaryButtonCompact } from "@/components/button-styles";
import { joinErrorMessage } from "@/components/join-error";
import { SubmitButton } from "@/components/submit-button";
import { isRoomCode, normalizeRoomCode } from "@/lib/room-code";
import { leaveRoom } from "@/server/actions/rooms";
import { currentSeat, getOpenRoom, isBanned } from "@/server/rooms";
import { CopyCodeButton } from "./copy-code-button";
import { RoomLive } from "./room-live";
import { JoinRoomForm } from "./join-room-form";

const card = "flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6";
// The one-card states (sign in, no such room, loading) keep a narrow column inside the wide page.
const narrow = `${card} mx-auto w-full max-w-xl`;

export default function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[1232px] flex-col justify-center gap-5 p-4 sm:p-6">
      <Suspense fallback={<RoomSkeleton />}>
        <Room params={params} />
      </Suspense>
    </main>
  );
}

// "Loading" is the same shape as the content: a header block and a few player rows.
function RoomSkeleton() {
  return (
    <div className={narrow} aria-busy="true">
      <p className="sr-only">Loading room…</p>
      <div className="h-12 rounded-chip bg-surface-soft" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-14 rounded-2xl bg-surface-soft" />
      ))}
    </div>
  );
}

async function Room({ params }: { params: Promise<{ code: string }> }) {
  await io();
  const code = normalizeRoomCode((await params).code);
  const session = await auth();

  if (!session?.user?.id) {
    return (
      <section className={narrow}>
        <h1 className="font-display text-2xl font-bold">Sign in to join this room</h1>
        <p className="text-ink-soft">You need a nickname before you can sit at the table. We&apos;ll bring you back here.</p>
        <form
          action={async () => {
            "use server";
            // Only a well-formed code goes into the return path.
            await signIn(undefined, { redirectTo: isRoomCode(code) ? `/rooms/${code}` : "/" });
          }}
        >
          <SubmitButton className={primaryButton}>Sign in as a guest</SubmitButton>
        </form>
      </section>
    );
  }

  const room = isRoomCode(code) ? await getOpenRoom(code) : null;
  if (!room) {
    return (
      <section className={narrow}>
        <h1 className="font-display text-2xl font-bold">This room doesn&apos;t exist or has closed</h1>
        <p className="text-ink-soft">Check the code with whoever invited you, or start a new room.</p>
        <Link href="/" className={`${primaryButton} self-start`}>
          Go home
        </Link>
      </section>
    );
  }

  const me = session.user.id;
  const seated = room.members.some((m) => m.userId === me);
  const otherSeat = seated ? null : await currentSeat(me);
  // A banned player gets this message instead of Join this room. It is also where a ban lands for someone
  // who is on the page: room-live refreshes when they leave the member list.
  const banned = !seated && (await isBanned(room.id, me));

  return (
    <>
      {/* No card: one slim row on the page background that wraps when it's narrow. The name isn't a link, so a seated
          player can't leave the room by accident. */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* The logo mark: a gavel on a raised brand tile. Decorative. */}
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border-b-4 border-brand-deep bg-brand">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 4l6 6M11 7l6 6M8.5 9.5l6 6M4 20l7-7" />
            </svg>
          </span>
          <span className="font-display text-2xl font-bold">Web Auction</span>
          <h1 className="rounded-full bg-surface px-3.5 py-1.5 text-sm font-semibold">
            Room{" "}
            <span data-testid="room-code" className="font-display font-bold tracking-[0.12em]">
              {room.code}
            </span>
          </h1>
        </div>
        <div className="flex gap-2.5">
          <CopyCodeButton code={room.code} />
          {seated && (
            <form action={leaveRoom}>
              <SubmitButton className={secondaryButtonCompact}>
                Leave<span className="sr-only"> room</span>
              </SubmitButton>
            </form>
          )}
        </div>
      </header>

      {!seated && (
        <section className={`${card} min-[860px]:w-3/5`} aria-label={banned ? "Banned" : "Join this room"}>
          {banned ? (
            <>
              <h2 className="font-display text-xl font-bold">You were banned from this room</h2>
              <p className="text-ink-soft">The room master has to unban you before you can join again.</p>
              <Link href="/" className={`${primaryButton} self-start`}>
                Go home
              </Link>
            </>
          ) : otherSeat ? (
            <>
              <p role="alert" className="font-semibold text-danger">
                {joinErrorMessage("seated")}
              </p>
              <Link href={`/rooms/${otherSeat.code}`} className={`${primaryButton} self-start`}>
                Go to room {otherSeat.code}
              </Link>
            </>
          ) : (
            <JoinRoomForm code={room.code} />
          )}
        </section>
      )}

      {/* Only seated players join the socket room (and get a chat); the server would answer no_seat to anyone else. */}
      <RoomLive live={seated} code={room.code} me={me} initialMembers={room.members} />
    </>
  );
}
