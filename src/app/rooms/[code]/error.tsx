"use client";

import { primaryButton } from "@/components/button-styles";

export default function RoomError({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center p-4 sm:p-6">
      <section className="flex flex-col gap-4 rounded-card bg-surface p-6 shadow-card">
        <h1 className="font-display text-2xl font-bold">Something went wrong</h1>
        <p role="alert" className="rounded-chip bg-danger-soft p-3 font-semibold text-danger">
          We couldn&apos;t load this room. Try again in a moment.
        </p>
        <button onClick={reset} className={`${primaryButton} self-start`}>
          Try again
        </button>
      </section>
    </main>
  );
}
