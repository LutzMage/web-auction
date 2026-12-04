# Plan 001: Lobby

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/001-lobby` |

## Context

Spec 001 adds rooms with 6-character codes, seats, live presence with a 2-minute grace, and a stored text chat. Today the app only has guest sign-in, a `users` table, a Redis client nobody uses, and a Socket.IO server that checks the session and does nothing else.

The work grows the lobby in three steps that each run on their own: first rooms and seats, then live presence, then chat. Each step goes through the database, the server and the pages, so the database expert, the backend developer and the frontend developer can work on it in parallel. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Where room logic lives | `src/server/rooms.ts`, `src/server/presence.ts`, `src/server/chat.ts`: plain functions that take the database and Redis clients | Tests call them directly, without Next.js or a socket. Server Actions, socket handlers and the grace sweep all call the same functions. |
| Server Actions | One `"use server"` file, `src/server/actions/rooms.ts`, owned by the backend developer | Pages import the actions. The rules (seats, codes, rate limits) stay with the backend. |
| Shared Socket.IO instance | `src/server/io.ts` exports `getIo()`. `server.ts` stores the instance on `globalThis`. The database and Redis clients sit on `globalThis` too | Server Actions are bundled apart from `server.ts` (spec, Technologies). Phase 0 proves this works before anything depends on it. |
| Event contract | `src/lib/events.ts`: event names and types, plus Zod schemas for what clients send | The server and the pages import the same file (spec, Technologies). Only client payloads are untrusted, so only they get schemas. |
| Test database | A second database on the same PostgreSQL, named after the development one plus `_test` (`auction_test`). Vitest points `DATABASE_URL` at it, refuses any database not ending in `_test`, and runs the migrations before the tests | Integration tests can create and delete rooms freely without touching the development data. |
| End-to-end tests | Playwright, Chromium only, against the dev server that's already running at `http://localhost:3000`. No `webServer` in its config. Assertions wait up to 15 s | Only one `next dev` can run per folder, and teammates never start one. Each test signs in fresh guests, so tests don't trip over each other's rooms. The dev server compiles a route on its first visit, which can take longer than Playwright's default 5 s. On a PC short on memory, run with `--workers=2`. |
| Grace sweep | Every 5 seconds, started by `server.ts` | "Every few seconds" in the spec. A seat frees between 2:00 and 2:05 after the last tab closes. |
| Online count | Count the player's sockets in the Socket.IO room (`fetchSockets`) when one disconnects | No extra Redis state for presence: the sockets are the truth, and the snapshot is rebuilt on reconnect anyway. |
| Redis in tests | Redis database 1 | The dev server's grace sweep can't remove the tests' entries. |
| Chat rate limit | A sliding window per player: a Redis sorted set, pruned, counted and added to in one Lua script. Rejected sends don't count | The limit holds in any 10-second span, even when two tabs send at the same moment. A fixed window lets 20 through around its edge. |
| Chat delivery | The sending socket gets its message in the ack; `chat:message` goes to everyone else in the room. Pages sort by `id` and drop duplicates | The pending copy never shows twice, and arrival order doesn't matter. |
| Room page socket | `room-live.tsx` owns the socket, the snapshot and an outbox of unconfirmed messages. It sends them only after `room:enter` answers, and never times out an ack | A timeout plus a retry would send a message twice. A message in flight when the connection drops is marked "Not sent" instead. shortcut: if the server fails while saving, it never answers, so the message stays "Sending…" until a reload. |

## Phase 0: Prerequisites

Tools, test setup and the one risky piece of plumbing, before any feature work.

- **User:** create the test database and install Playwright's browser in WSL. Both need `sudo`, so the agents can't run them.
- **Lead:** create the branch `feature/001-lobby`.
- **Backend developer:**
  - Install Vitest and add `npm test`, with a config that uses `auction_test` and migrates it first.
  - Install Playwright and add `npm run test:e2e`, with `playwright.config.ts` at the root and the tests in `e2e/`.
  - Add `src/server/io.ts` and share the instance from `server.ts`. Prove it with a throwaway Server Action that emits an event a connected page receives, then delete the throwaway.
- **Database expert:** cache the database pool on `globalThis`, as the shortcut comment in `src/db/index.ts` suggests. The new Server Actions and socket handlers reload often in development.
- **Frontend developer:** apply the design guidelines' Tailwind setup: fonts in `src/app/layout.tsx`, tokens and focus style in `src/app/globals.css`. Restyle the existing home page with the tokens.

**Done when:** `npm test` runs (even with no tests), `npm run test:e2e` runs against the dev server, and the shared instance works from a Server Action.

## Phase 1: Rooms and seats

Players create a room, join it by code or link, see who holds a seat, and leave. The member list comes from the database when the page loads. It doesn't update live until phase 2.

- **Database expert:** `rooms` and `room_members` with their partial unique indexes and the seat-count index (spec, Data layer). One migration, applied to the development and test databases.
- **Backend developer** (tests first):
  - Room codes: generate with `crypto.randomInt` from the 31-character alphabet, and normalize typed codes (uppercase, no spaces or dashes). Unit tests.
  - `createRoom`, `joinRoom`, `leaveRoom`, `currentSeat`, and closing a room when its last seat frees. Integration tests against `auction_test`, including two players racing for the last seat and a player trying to hold two seats.
  - The limit of 10 failed join attempts per minute, in Redis.
  - Server Actions for create, join and leave. Each checks the session, calls the functions above, and redirects.
- **Frontend developer:**
  - Home page: signed out, signed in without a seat (create button and join form with errors under the field), and signed in with a seat ("You're in room …").
  - Room page `/rooms/[code]`: header with code, copy button and Leave. Member list with the room master badge. **Join this room** for players without a seat. "This room doesn't exist or has closed".
  - End-to-end tests: create a room, join by a messy code, room full, leave.

**Done when:** two browsers can create, join and leave a room, and AC-01, AC-03, AC-04, AC-10 and AC-11 pass by hand.

## Phase 2: Live presence and reconnecting

The member list updates live, players show as online or away, and dropped connections get the 2-minute grace.

- **Backend developer** (tests first):
  - `src/lib/events.ts` with `room:enter` and `room:members`.
  - The `room:enter` handler: check the seat, join the Socket.IO room, reply with the snapshot (room and members for now).
  - Presence: online while one of the player's sockets is in the room. Grace deadlines in a Redis sorted set: set when the last socket leaves and when a seat is created, cleared on connect.
  - The sweep every 5 seconds, and fresh deadlines for open seats when the server starts.
  - Broadcast `room:members` after every seat change: Server Actions, socket events and the sweep.
  - Tests for the grace rules with a fake clock, and an integration test of the socket flow.
- **Frontend developer:**
  - A client component on the room page connects, sends `room:enter`, renders the snapshot and applies `room:members`.
  - Online and away shown as text with a matching dot.
  - The "Reconnecting…" banner, and sending `room:enter` again on reconnect.
  - End-to-end test: two players see each other online, one leaves, the other sees it right away.

**Done when:** AC-02, AC-07, AC-08, AC-09 and AC-12 pass by hand.

## Phase 3: Chat

Players talk in the room. Messages are stored, and entering the room shows the last 50.

- **Database expert:** `messages` with its CHECK constraint and the `(room_id, id)` index. One migration.
- **Backend developer** (tests first):
  - `chat:send` and `chat:message` in the event contract.
  - Validate, rate-limit (10 per 10 seconds), store, broadcast, and reply with the stored message or an error.
  - Add the last 50 messages to the `room:enter` snapshot.
  - Tests for length limits, the rate limit, order, and the 50-message window.
- **Frontend developer:**
  - The chat panel from the design guidelines: a `role="log"` list, your own messages styled apart, local HH:MM times, and following new messages unless the player has scrolled up.
  - Sending: pending right away, confirmed by the reply, or "Not sent" with the reason and a retry button.
  - Small screens: members above the chat, the message box kept at the bottom of the screen.
  - End-to-end test: two players chat and see the same order.

**Done when:** AC-05, AC-06 and AC-13 pass by hand.

## Phase 4: Documentation

The lead does this phase, a piece at a time as phases finish.

- README: the new scripts (`npm test`, `npm run test:e2e`), the test database, the Playwright browser install, and the new folders in the layout section.
- This plan and the spec: record anything the build changed.
- Roadmap: milestone 1's status.

## Phase 5: Quality gates

QA runs every gate at the end of each phase, and once more over the whole branch:

| Gate | Command |
| --- | --- |
| Lint | `npm run lint` |
| Types | `npx tsc --noEmit` |
| Unit and integration tests | `npm test` |
| Build | `npm run build` |
| End-to-end tests | `npm run test:e2e` (with the dev server running) |

Failures go to the owner of the failing file.

## Phase 6: Manual acceptance

You check AC-01 to AC-15 from the spec, by hand, in two or more browsers (one in a private window). No agent runs this phase. AC-14 (keyboard only) and AC-15 (360px wide) need a keyboard and the browser's device toolbar.

## Who works when

```mermaid
flowchart LR
  P0[Phase 0<br>Prerequisites] --> P1[Phase 1<br>Rooms and seats]
  P1 --> P2[Phase 2<br>Presence]
  P2 --> P3[Phase 3<br>Chat]
  P3 --> P5[Phase 5<br>Final gates]
  P5 --> P6[Phase 6<br>Manual acceptance]
```

Inside each phase the database expert goes first. The backend developer writes tests and logic while the frontend developer builds the screens against the planned function names and event types. They meet at the Server Actions and `src/lib/events.ts`. Each phase stops for your approval before the next one starts.
