import { io } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { auth, signIn, signOut } from "@/auth";
import { primaryButton, primaryButtonBig, secondaryButton } from "@/components/button-styles";
import { JoinCodeForm } from "@/components/join-code-form";
import { SubmitButton } from "@/components/submit-button";
import { createRoom, leaveRoom } from "@/server/actions/rooms";
import { currentSeat } from "@/server/rooms";
import { SocketStatus } from "./socket-status";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-4 sm:p-6">
      <div className="flex flex-col gap-6 rounded-card bg-surface p-6 shadow-card">
        <h1 className="font-display text-3xl font-bold">Web Auction</h1>
        <Suspense fallback={<p className="text-ink-soft">Loading…</p>}>
          <Player />
        </Suspense>
      </div>
    </main>
  );
}

// Renders per request behind the Suspense boundary. io() keeps it out of prerendering:
// auth() reads the session cookie, and Auth.js makes a random CSRF token on every call.
async function Player() {
  await io();
  const session = await auth();
  if (!session?.user?.id) {
    return (
      <form
        action={async () => {
          "use server";
          await signIn();
        }}
      >
        <button className={primaryButton}>Sign in as a guest</button>
      </form>
    );
  }
  const seat = await currentSeat(session.user.id);
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold">Signed in as {session.user.name}</p>
        <SocketStatus />
      </div>
      {seat ? (
        <section aria-labelledby="seat-heading" className="flex flex-col gap-3 rounded-panel bg-page p-4">
          <h2 id="seat-heading" className="font-display text-lg font-semibold">
            You&apos;re in room <span className="tracking-[0.12em]">{seat.code}</span>
          </h2>
          <div className="flex flex-wrap gap-3">
            <Link href={`/rooms/${seat.code}`} className={primaryButton}>
              Go back
            </Link>
            <form action={leaveRoom}>
              <SubmitButton className={secondaryButton}>Leave room</SubmitButton>
            </form>
          </div>
        </section>
      ) : (
        <>
          <form action={createRoom}>
            <SubmitButton className={`${primaryButtonBig} w-full`}>Create a room</SubmitButton>
          </form>
          <JoinCodeForm />
        </>
      )}
      <form
        action={async () => {
          "use server";
          await signOut();
        }}
      >
        <button className={secondaryButton}>Sign out</button>
      </form>
    </>
  );
}
