"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { auth } from "@/auth";
import * as rooms from "@/server/rooms";
import type { JoinError } from "@/server/rooms";
import { getIo } from "@/server/io";
import { broadcastMembers, freeSeat } from "@/server/presence";

export type { JoinError };
export type JoinState = { error?: JoinError };

// Anything that isn't a short string can't be a code: it becomes "" and fails as not_found (and counts as a failed join).
const CodeField = z.string().max(32).catch("");

async function playerId() {
  const session = await auth();
  if (!session?.user?.id) redirect("/");
  return session.user.id;
}

export async function createRoom(): Promise<void> {
  const userId = await playerId();
  const created = await rooms.createRoom(userId);
  // A player who already has a seat goes back to it.
  const code = created.ok ? created.code : (await rooms.currentSeat(userId))?.code;
  redirect(code ? `/rooms/${code}` : "/");
}

export async function joinRoom(_state: JoinState, formData: FormData): Promise<JoinState> {
  const userId = await playerId();
  const joined = await rooms.joinRoom(userId, CodeField.parse(formData.get("code")));
  if (!joined.ok) return { error: joined.error };
  await broadcastMembers(getIo(), joined.roomId);
  redirect(`/rooms/${joined.code}`);
}

export async function leaveRoom(): Promise<void> {
  await freeSeat(getIo(), await playerId());
  redirect("/");
}
