import { io } from "next/cache";
import { Suspense } from "react";
import { auth, signIn, signOut } from "@/auth";
import { SocketStatus } from "./socket-status";

export default function Home() {
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-8">
      <h1 className="text-2xl font-bold">Web Auction</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Player />
      </Suspense>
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
        <button className="underline">Sign in as a guest</button>
      </form>
    );
  }
  return (
    <>
      <p>Signed in as {session.user.name}</p>
      <SocketStatus />
      <form
        action={async () => {
          "use server";
          await signOut();
        }}
      >
        <button className="underline">Sign out</button>
      </form>
    </>
  );
}
