import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { auth, signIn } from "@/auth";
import { primaryButton, secondaryButton } from "@/components/button-styles";
import { joinErrorMessage } from "@/components/join-error";
import { SubmitButton } from "@/components/submit-button";
import { isRoomCode, normalizeRoomCode } from "@/lib/room-code";
import { leaveRoom } from "@/server/actions/rooms";
import { currentSeat, getOpenRoom } from "@/server/rooms";
import { CopyCodeButton } from "./copy-code-button";
import { JoinRoomForm } from "./join-room-form";

const card = "flex flex-col gap-4 rounded-card bg-surface p-5 shadow-card sm:p-6";
// Seat colors by position. Full class names, so Tailwind can see them.
const SEAT_BG = ["bg-seat-1", "bg-seat-2", "bg-seat-3", "bg-seat-4", "bg-seat-5", "bg-seat-6"];

export default function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 p-4 sm:p-6">
      <Suspense fallback={<RoomSkeleton />}>
        <Room params={params} />
      </Suspense>
    </main>
  );
}

// "Loading" is the same shape as the content: a header block and a few player rows.
function RoomSkeleton() {
  return (
    <div className={card} aria-busy="true">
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
      <section className={card}>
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
      <section className={card}>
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

  return (
    <>
      <header className={`${card} sm:flex-row sm:items-center sm:justify-between`}>
        <h1 className="font-display text-sm font-semibold text-ink-soft">
          Room code
          <span data-testid="room-code" className="block text-4xl font-bold tracking-[0.12em] text-ink">
            {room.code}
          </span>
        </h1>
        <div className="flex flex-wrap gap-3">
          <CopyCodeButton code={room.code} />
          {seated && (
            <form action={leaveRoom}>
              <SubmitButton className={secondaryButton}>Leave room</SubmitButton>
            </form>
          )}
        </div>
      </header>

      {!seated && (
        <section className={card} aria-label="Join this room">
          {otherSeat ? (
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

      <section className={card} aria-labelledby="players-heading">
        <h2 id="players-heading" className="font-display text-lg font-semibold">
          Players · {room.members.length} of 6
        </h2>
        <ul className="flex flex-col gap-3">
          {room.members.map((m, i) => (
            <li key={m.userId} className="flex items-center gap-3 rounded-2xl bg-surface-soft p-3">
              {/* Decorative: the name next to it is the content. Text on seat colors is always ink. */}
              <span
                aria-hidden="true"
                className={`flex size-9 shrink-0 items-center justify-center rounded-xl font-display font-bold text-ink ${SEAT_BG[i % 6]}`}
              >
                {m.name.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate font-semibold">
                {m.name}
                {m.userId === me && <span className="font-normal text-ink-soft"> (you)</span>}
              </span>
              {m.isMaster && <span className="rounded-full bg-lemon px-3 py-1 text-sm font-semibold">Room master</span>}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
