import { io } from "next/cache";
import { Suspense } from "react";
import { auth, signIn, signOut } from "@/auth";
import { SocketStatus } from "./socket-status";

// Raised buttons from docs/design-guidelines.md: a darker bottom ledge that shrinks when pressed.
const primaryButton =
  "min-h-11 rounded-chip border-b-4 border-brand-deep bg-brand px-5 font-display text-base font-bold text-white active:translate-y-0.5 active:border-b-2";
const secondaryButton =
  "min-h-11 rounded-chip border-2 border-b-4 border-line-strong bg-surface px-5 font-display text-base font-semibold text-ink active:translate-y-0.5 active:border-b-2";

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
  if (!session?.user) {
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
  return (
    <>
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold">Signed in as {session.user.name}</p>
        <SocketStatus />
      </div>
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
