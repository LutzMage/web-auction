// The auction master in the game (spec 005): which chat messages it reads, how a reading applies, and what it says.
// auction-master.ts only answers what a message meant; this module decides what that does to the auction.
import { count, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { readings } from "@/db/schema";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { ChatMessage } from "@/lib/events";
import { redis } from "@/lib/redis";
import { auctionKey, auctionState, placeBid } from "./auction";
import { readMessage, warmUp, type AuctionContext, type ReadResult, type Tokens } from "./auction-master";
import { lastMessages, storeLine } from "./chat";
import { activePlayers } from "./game";
import { roomChannel, type AppServer } from "./io";
import { line, refusalLine, type Language, type LineEvent } from "./lines";
import type { Ticket } from "./offer-queue";

/** Each read has this long from its message's arrival; then it fails and the offers behind it go on. */
export const READ_MS = 3_000;
const WARM_UP_MS = 30_000;
const RECENT = 10;

/** What the game needs from the reader; tests pass a fake. */
export type Reader = {
  read(message: string, context: AuctionContext, signal: AbortSignal): Promise<ReadResult>;
  warmUp(signal: AbortSignal): Promise<ReadResult>;
};
type PlayerMessage = Extract<ChatMessage, { from: "player" }>;

// One line each, never the message's text, Strata's address or its key.
const log = (text: string) => console.log(`auction master: ${text}`);
const tokensText = (t?: Tokens) => (t ? `${t.input} tokens in (${t.reused ?? "?"} reused), ${t.output} out, ` : "");

/** The switch: on only with AUCTION_MASTER=on and both Strata settings. Logs one line saying which. */
export function readerFromEnv(env: Record<string, string | undefined> = process.env): Reader | null {
  const { AUCTION_MASTER: on, AUCTION_MASTER_URL: url, AUCTION_MASTER_KEY: key } = env;
  if (on !== "on") {
    log("off (AUCTION_MASTER isn't on)");
    return null;
  }
  if (!url || !key) {
    log("off (AUCTION_MASTER_URL or AUCTION_MASTER_KEY is missing)");
    return null;
  }
  log("on");
  const config = { url, key };
  return { read: (m, c, signal) => readMessage(config, m, c, signal), warmUp: (signal) => warmUp(config, signal) };
}

/** At each game start, fire and forget: Strata builds the kept prompt before the first offer needs it. */
export function warmUpReader(reader: Reader): void {
  reader
    .warmUp(AbortSignal.timeout(WARM_UP_MS))
    .then((r) =>
      log(r.ok ? `warm-up: ${r.ms} ms, ${r.tokens.reused ?? "?"} of ${r.tokens.input} prompt tokens reused` : `warm-up failed: ${r.reason}, ${r.ms} ms`),
    )
    .catch((err) => console.error("auction master: warm-up failed", err));
}

// Reads run only in server.ts's process, so plain module state does. One entry per room that had a read.
// shortcut: never trimmed, as rooms are few; drop a room's entries when it closes if that changes.
const roomLanguage = new Map<string, Language>(); // English until the room's first reading, then the latest
const cantReadPosted = new Map<string, string>(); // room id → the auction that got the "can't read" line

/**
 * Posts an auction master line to the whole room: in `language`, else the room's (turn, sale and cancel lines).
 * Never throws: a lost line mustn't stop a turn, a sale or a reply.
 */
export async function sayToRoom(io: AppServer, roomId: string, event: LineEvent, language = roomLanguage.get(roomId) ?? "en"): Promise<void> {
  try {
    io.to(roomChannel(roomId)).emit("chat:message", await storeLine(roomId, line(event, language)));
  } catch (err) {
    console.error("auction master: posting a line failed", err);
  }
}

/**
 * Reads a chat message for an offer if it's readable, then applies the reading in its turn. `ticket` is the
 * message's place in the room's arrival order, taken when it arrived; this uses or drops it. Never throws.
 */
export async function readChat(io: AppServer, reader: Reader, ticket: Ticket, roomId: string, message: PlayerMessage): Promise<void> {
  try {
    // /bid is the bid box's command, not something to read.
    if (/^\/bid\b/i.test(message.body)) return ticket.drop();
    // Only during a running auction (a break has none), and only an active player's message.
    const auction = await redis.hgetall(auctionKey(roomId));
    if (!auction.id) return ticket.drop();
    const [players, history] = await Promise.all([activePlayers(db, auction.gameId), lastMessages(roomId)]);
    if (!players.some((p) => p.userId === message.userId)) return ticket.drop();

    const context: AuctionContext = {
      item: { name: auction.itemName, startingPrice: Number(auction.startingPrice) },
      offer: auction.offer ? { amount: Number(auction.offer), bidder: auction.bidderName } : null,
      players: players.map(({ name, money }) => ({ name, money })),
      author: message.name,
      recent: history
        .filter((m) => m.id < message.id)
        .slice(-RECENT)
        .map(({ name, body }) => ({ name, body })),
    };
    // The 3 seconds count from the arrival, not from here: the sale may be waiting on this read.
    const signal = AbortSignal.timeout(Math.max(0, ticket.arrivedAt + READ_MS - Date.now()));
    const result = await reader.read(message.body, context, signal);
    await ticket.run(() => apply(io, roomId, auction, message, ticket.arrivedAt, result));
  } catch (err) {
    ticket.drop(); // no-op once it ran: run frees its place even when apply throws
    console.error("auction master: reading a message failed", err);
  }
}

async function apply(
  io: AppServer,
  roomId: string,
  auction: Record<string, string>,
  message: PlayerMessage,
  arrivedAt: number,
  result: ReadResult,
): Promise<void> {
  const say = (e: LineEvent, language: Language) => sayToRoom(io, roomId, e, language);
  const row = {
    messageId: message.id,
    gameId: auction.gameId,
    inputTokens: result.tokens?.input ?? null,
    cacheReadTokens: result.tokens?.reused ?? null,
    outputTokens: result.tokens?.output ?? null,
    latencyMs: result.ms,
  };
  const about = `room ${roomId}, message ${message.id}`;

  if (!result.ok) {
    await record({ ...row, result: "failed", failure: result.reason });
    log(`${about}: failed: ${result.reason}, ${tokensText(result.tokens)}${result.ms} ms`);
    // Once per auction: the next read would likely fail too, and the room needs telling only once.
    if (cantReadPosted.get(roomId) !== auction.id) {
      cantReadPosted.set(roomId, auction.id);
      await say({ kind: "cant_read" }, roomLanguage.get(roomId) ?? "en");
    }
    return;
  }

  const { reading, amount, language } = result.reading;
  roomLanguage.set(roomId, language);
  let verdict: string | null = null;
  let event: LineEvent | null = reading === "unclear" ? { kind: "unclear", name: message.name } : null;
  if (reading === "offer" && amount !== null) {
    // Always the author's offer: the reading has no bidder, so nothing in the message can name another player.
    // On time by its arrival; the countdown restarts from now.
    const bid = await placeBid(message.userId, amount, Date.now(), arrivedAt, "chat");
    verdict = bid.ok ? "accepted" : bid.error;
    event = bid.ok ? { kind: "accepted", name: message.name, amount } : refusalLine(bid, message.name);
    if (bid.ok) io.to(roomChannel(roomId)).emit("auction:state", await auctionState(roomId));
  }
  await record({ ...row, result: reading, amount, language, verdict });
  log(`${about}: ${reading}${amount !== null ? ` $${amount}` : ""} (${language})${verdict ? `, ${verdict}` : ""}, ${tokensText(result.tokens)}${result.ms} ms`);
  if (event) await say(event, language);
}

// The row is for the totals: failing to write it (the database briefly unreachable, say) mustn't cost the
// player their line.
async function record(values: typeof readings.$inferInsert) {
  await db
    .insert(readings)
    .values(values)
    .catch((err) => console.error("auction master: storing a reading failed", err));
}

// On globalThis: broadcastPlay also runs in Next's bundle (a Server Action freeing a seat can end the game).
const store = globalThis as typeof globalThis & { gameTotalsLogged?: Set<string> };
// shortcut: one id per finished game for the process's life; move it to Redis if that ever matters.
const totalsLogged = (store.gameTotalsLogged ??= new Set());

/** Logs a finished game's reads once: how many, the tokens and the time. Nothing for a game with no reads. */
export async function logGameTotals(gameId: string): Promise<void> {
  if (totalsLogged.has(gameId)) return;
  totalsLogged.add(gameId);
  const sum = (column: AnyPgColumn) => sql`coalesce(sum(${column}), 0)`.mapWith(Number);
  const [t] = await db
    .select({
      reads: count(),
      failed: sql`count(*) FILTER (WHERE ${readings.result} = 'failed')`.mapWith(Number),
      input: sum(readings.inputTokens),
      reused: sum(readings.cacheReadTokens),
      output: sum(readings.outputTokens),
      ms: sum(readings.latencyMs),
    })
    .from(readings)
    .where(eq(readings.gameId, gameId));
  if (t.reads === 0) return;
  log(`game ${gameId}: ${t.reads} reads (${t.failed} failed), ${t.input} tokens in (${t.reused} reused), ${t.output} out, ${t.ms} ms reading`);
}
