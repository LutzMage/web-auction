# Roadmap: Web Auction

How the game described in [the intent](intent.MD) gets built, one playable step at a time. Every milestone ends with something you can open in the browser and use.

Each milestone becomes one spec under `docs/specs/NNN/`, written with the spec-definition skill. Its spec, plan and checklist hold the details: this page only says what each milestone is for, what it needs, and what to decide before it starts.

## Status

The number is the suggested order. "Needs" lists the milestones that must be done first.

| # | Milestone | Spec | Status | Needs |
| --- | --- | --- | --- | --- |
| 0 | [Foundation](#0-foundation) | none | Done | |
| 1 | [Lobby](#1-lobby) | [001](specs/001/spec.md) | Done | 0 |
| 2 | [Room master tools](#2-room-master-tools) | [002](specs/002/spec.md) | Done | 1 |
| 3 | [One auction](#3-one-auction) | [003](specs/003/spec.md) | Done | 1 |
| 4 | [A full game](#4-a-full-game) | [004](specs/004/spec.md) | Done | 3 |
| 5 | [Auction master in the chat](#5-auction-master-in-the-chat) | [005](specs/005/spec.md) | Done | 3 |
| 6 | [Camera and microphone](#6-camera-and-microphone) | [006](specs/006/spec.md) | Done | 2 |
| 7 | [Auction master on voice](#7-auction-master-on-voice) | 007 | Not started | 5, 6 |
| 8 | [Results and history](#8-results-and-history) | 008 | Not started | 4 |

```mermaid
graph LR
  M0[0 Foundation] --> M1[1 Lobby]
  M1 --> M2[2 Room master tools]
  M1 --> M3[3 One auction]
  M3 --> M4[4 A full game]
  M3 --> M5[5 Auction master in the chat]
  M2 --> M6[6 Camera and microphone]
  M5 --> M7[7 Auction master on voice]
  M6 --> M7
  M4 --> M8[8 Results and history]
```

Milestone 6 touches different code from 3 to 5 (WebRTC in the browser and its own signaling events), so it can run alongside them.

## 0. Foundation

Done. What exists:

- One Node process (`server.ts`) runs Next.js 16 and Socket.IO.
- Guest sign-in with Auth.js. Sockets reuse the same session cookie.
- PostgreSQL with Drizzle: the `users` table and its first migration.
- A Redis client, not used yet.
- The development setup in WSL, with file polling so edits from Windows reload the server.
- The standing team in `.claude/agents/`.

Still missing, and added in phase 0 of milestone 1: a test runner (Vitest) and end-to-end tests (Playwright), so QA can run all five gates.

## 1. Lobby

Done with [spec 001](specs/001/spec.md): 6 seats per room, and 6-character codes without the easily confused 0, O, 1, I and L.

**Goal:** friends get into the same room and talk.

- Create a room and get a short code. Join by typing it. A room holds 6 players.
- See who's in the room and who's online, as it changes.
- Text chat in the room.
- Reloading the page or a dropped connection gives you the same seat back.

**Learn:** Socket.IO rooms, broadcasts, acknowledgements and reconnecting; Server Actions; Zod on every client message; the first tables designed with their indexes.

**Decide first:** how many players fit in a room (suggested: 6), and the code format (length, and leaving out characters that are easy to confuse, such as 0 and O).

**Demo:** two private windows join by code and chat. One reloads and keeps its seat.

## 2. Room master tools

**Goal:** the room master keeps the room in order.

- Mute a player: their chat messages stop reaching anyone.
- Ban a player: they're removed and can't rejoin with the code.
- Hand the room master role to another player. When the room master leaves, the player who has been in the room longest takes over.

**Learn:** authorization on the server: every handler checks who is asking, whatever the client shows.

**Decide first:** what mute blocks, and what happens when the room master leaves. Known limit: a banned guest can come back as a new guest.

**Demo:** the room master mutes one player, whose messages disappear for everyone, and bans another, who can't get back in.

## 3. One auction

Done with [spec 003](specs/003/spec.md):
- **Money and items:** $500 per player per room, and 34 sharp-tcg cards as items.
- **Opening:** auctions start with no offer, and anyone can offer the starting price.
- **The forced bid:** the marked player buys at the starting price only if nobody offers. The mark moves in seat order.
- **Raises:** the smallest raise is $1.
- **Visibility:** everyone sees everyone's money.

**Goal:** one item is sold by the rules, using the bid box.

- An item goes up with a starting price. The server marks a player, who opens the auction at that price.
- The others raise with a button or `/bid 150`. Each accepted offer restarts the 10-second countdown.
- When the countdown ends, the highest offer wins: the money moves and the item changes hands exactly once.
- Everyone sees the current offer, who made it and the countdown, and everyone's money if players can see each other's.

**Learn:** a clock the server owns, rejecting late offers, race conditions (two offers at the same moment, selling exactly once), live state in Redis, and `useOptimistic`.

**Decide first:** how the forced minimum is set, what happens when the marked player can't pay, whether the marked player can raise again after being outbid, the smallest raise, and whether players see each other's money.

**Demo:** three windows bid against each other in the last second. Exactly one of them wins, and the money adds up.

## 4. A full game

Done with [spec 004](specs/004/spec.md):
- **Money:** $800 per player per game. Money, cards and points belong to the game, so each game starts fresh.
- **Turns:** each turn is one auction. A 30-second break follows each sale, and the room master can cut it short with **Next card**.
- **Points:** C 20, B 40, A 60, S 80, plus +20, +50 or +100 for 2, 3 or 4 cards of one family.
- **The end:** a player is done at 4 cards, or out when they can't pay any card left. The game ends when fewer than 2 can still play. A tie on points goes to more money.
- **Edges:** a player who leaves keeps their game; a late joiner watches until the next game; a ban takes a player out of the ranking; a restart picks the game up where it was.

**Goal:** a game from the first turn to the winner.

- Each turn brings a new item and a new marked player.
- Items belong to sets of 4, and each item is worth points. A seed catalog of placeholder items provides names, points, sets and starting prices.
- The game ends when every player has completed a collection or run out of money. The player with the most points wins.
- A restarted server picks the game up where it was, and the results are saved to the database.

**Learn:** the game loop as a state machine, game state that survives restarts, and transactions for the final results.

**Decide first:** the rest of the open questions in the intent (spec 003 already settles the marked player order): the money and the prices (spec 003 gives $500 a player, so a full room's $3,000 can't buy all 34 items, whose starting prices add up to $3,180), the points for owning several items of one family, what makes a collection, whether finished players keep bidding, when a player counts as out of money, what happens when the items or the active players run out, the tiebreaker, a ban during a game, and joining a game already running.

**Demo:** three players play a short game to the end, and the right player wins.

## 5. Auction master in the chat

**Goal:** an AI auction master runs auctions from what players write.

- During an auction, a local model reads each chat message and decides whether it's an offer, and for how much. Strata runs the model on the developer's PC, and the server reaches it through a Cloudflare tunnel. The server checks the rules, and the auction master announces the verdict.
- The bid box keeps working when the model is slow or down.
- An eval set of typed messages, in Spanish and English and including the tricky cases, tracks missed offers and invented offers separately. Build it before turning the auction master on in games.

**Learn:** running a model locally with Strata and reaching it through a Cloudflare tunnel; exact answers from a small model; slow and failed requests; evals.

**Decide first:** the auction master's open questions in the intent: unclear messages, undoing a misread offer, languages and the load per game. Needs Strata running on the PC, with its tunnel's address and key in `.env`.

**Demo:** "make it 200" in the chat becomes an accepted offer. "I'd never pay 300, haha" doesn't.

## 6. Camera and microphone

**Goal:** players see and hear each other.

- Each player turns their camera and microphone on or off.
- A WebRTC mesh of up to 6 players, with Socket.IO relaying the setup messages and a public STUN server.
- Muting a player (milestone 2) also silences their microphone.

**Learn:** WebRTC, signaling, STUN and TURN, and browser media permissions.

**Decide first:** nothing new. A TURN server for strict networks comes later.

**Demo:** three windows on two devices see and hear each other.

## 7. Auction master on voice

**Goal:** players make offers out loud.

- Speech recognition in the speaker's own browser turns speech into text, sent to the server with the moment the player started speaking.
- The on-time rule for spoken offers.
- Optionally, each browser reads the auction master's lines aloud.
- The eval set grows with transcribed speech, mistakes included.

**Learn:** speech recognition and speech synthesis in the browser, and timing rules for input that arrives late.

**Decide first:** which speech-to-text to use, when a spoken offer counts as on time, and whether the auction master speaks.

**Demo:** a player says "two hundred" and the offer is accepted. With the suggested on-time rule, it counts even when the text arrives just after the countdown ends.

## 8. Results and history

**Goal:** players look back at finished games.

- A results page for each game: the winner, the scores, and who bought what for how much.
- A player's list of past games.

**Learn:** Cache Components: `use cache`, `cacheTag`, and `updateTag` when a new game finishes.

**Demo:** a game that just ended appears in the history without a stale page.

## Later

Not planned yet. Each one needs a decision first.

- Deploy to a host that runs a long-lived process (Railway, Fly.io, Render or a VPS), with `AUTH_URL` set.
- A TURN server for players on strict networks.
- GitHub or Discord sign-in, so bans stick.

## How a milestone runs

1. **Spec:** written with the spec-definition skill, after settling that milestone's "Decide first" questions. It starts as `Draft` and becomes `Ready for development` with your approval.
2. **Plan and checklist:** phases that grow the feature step by step, always with Documentation, Quality Gates and Manual Acceptance.
3. **Build:** one session, or the standing team when the database, server and pages can move in parallel.
4. **Finish:** QA runs the gates, you do the manual acceptance and commit, the spec becomes `Done`, and the status table above is updated.
