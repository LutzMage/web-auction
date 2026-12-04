# Checklist 001: Lobby

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/001-lobby` |

Owners: **user**, **lead**, **db** (database expert), **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [x] **lead:** Create the branch `feature/001-lobby` and set the spec to `In progress`.
- [x] **user:** Create the test database in WSL: `sudo -u postgres psql -c "CREATE DATABASE auction_test OWNER auction"`.
- [x] **backend:** Install Vitest, add `npm test`, and configure it to use `auction_test` and run the migrations before the tests.
- [x] **backend:** Install Playwright, add `npm run test:e2e` and `playwright.config.ts` (Chromium, `baseURL` `http://localhost:3000`, tests in `e2e/`, no `webServer`).
- [x] **user:** After Playwright is installed, install its browser in WSL: `npx playwright install --with-deps chromium`.
- [x] **backend:** Add `src/server/io.ts` with `getIo()`, and store the Socket.IO instance on `globalThis` in `server.ts`.
- [x] **backend:** Prove that a Server Action can emit through `getIo()` to a connected page, then delete the throwaway action.
- [x] **db:** Cache the database pool on `globalThis` in `src/db/index.ts`, as its shortcut comment suggests. Server Actions and socket handlers reload often in development.
- [x] **frontend:** Load Fredoka and Inter in `src/app/layout.tsx`, and add the design guidelines' tokens and focus style to `src/app/globals.css`.
- [x] **frontend:** Restyle the current home page with the tokens.
- [x] **qa:** Run the gates.

## Phase 1: Rooms and seats

- [x] **db:** Add `rooms` and `room_members`, with the partial unique index on open room codes, the partial unique index on open seats per player, and the open-seat index per room.
- [x] **db:** Generate the migration and apply it to the development and test databases.
- [x] **backend:** Room code generation (`crypto.randomInt`, 31-character alphabet) and code normalization, with unit tests.
- [x] **backend:** `createRoom`, `joinRoom`, `leaveRoom` and `currentSeat` in `src/server/rooms.ts`, with integration tests.
- [x] **backend:** Integration test: two players race for the last seat, and exactly one gets it.
- [x] **backend:** Integration test: a player with a seat can't create or join another room.
- [x] **backend:** Integration test: the room closes when its last seat frees, and its code stops working.
- [x] **backend:** Limit failed join attempts to 10 per minute per player, in Redis, with a test.
- [x] **backend:** Server Actions for create, join and leave in `src/server/actions/rooms.ts`.
- [x] **frontend:** Home page: the signed-out, no-seat and seated states, and join errors under the field announced to screen readers.
- [x] **frontend:** Room page `/rooms/[code]`: header with code, copy button and Leave, and the member list with the room master badge.
- [x] **frontend:** Room page: **Join this room** without a seat, sign in first when signed out, and "This room doesn't exist or has closed".
- [x] **frontend:** End-to-end tests: create a room, join with a lowercase code with a space, room full, leave.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-01, AC-03, AC-04, AC-10 and AC-11 by hand, and approve moving to phase 2.

## Phase 2: Live presence and reconnecting

- [x] **backend:** `src/lib/events.ts` with the `room:enter` and `room:members` names, Zod schemas and types.
- [x] **backend:** `room:enter` handler: check the seat, join `room:<id>`, reply with the snapshot or `not_found`, `closed` or `no_seat`.
- [x] **backend:** Online and away from the player's sockets in the room.
- [x] **backend:** Grace deadlines in a Redis sorted set: set on the last disconnect and on a new seat, cleared on connect.
- [x] **backend:** The 5-second sweep that frees expired seats, and fresh deadlines for open seats when the server starts.
- [x] **backend:** Broadcast `room:members` after every seat change (Server Actions, socket events, sweep).
- [x] **backend:** Tests: grace rules with a fake clock, and the socket flow from connect to `room:members`.
- [x] **frontend:** Room page client component: connect, send `room:enter`, render the snapshot, apply `room:members`.
- [x] **frontend:** Online and away as text with a matching dot.
- [x] **frontend:** "Reconnecting…" banner, and `room:enter` again on reconnect.
- [x] **frontend:** End-to-end test: two players see each other online, and a leave shows up right away.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-02, AC-07, AC-08, AC-09 and AC-12 by hand, and approve moving to phase 3.

## Phase 3: Chat

- [x] **db:** Add `messages` with the CHECK on body length (1 to 500) and the `(room_id, id)` index. Generate and apply the migration.
- [x] **backend:** `chat:send` and `chat:message` in `src/lib/events.ts`.
- [x] **backend:** `chat:send` handler: trim, validate, rate-limit (10 per 10 seconds), store, broadcast, reply with the message or `invalid`, `rate_limited` or `no_seat`.
- [x] **backend:** Add the last 50 messages to the `room:enter` snapshot.
- [x] **backend:** Tests: length limits, rate limit, order, and the 50-message window.
- [x] **frontend:** Chat panel: `role="log"` list, own messages styled apart, local HH:MM times, follows new messages unless scrolled up.
- [x] **frontend:** Sending: pending, confirmed, or "Not sent" with the reason and a retry button.
- [x] **frontend:** Small screens: members above the chat, the message box kept at the bottom, nothing scrolls sideways at 360px.
- [x] **frontend:** End-to-end test: two players chat and see the same order.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-05, AC-06 and AC-13 by hand.

## Phase 4: Documentation

- [ ] **lead:** README: `npm test`, `npm run test:e2e`, the test database, the Playwright browser install, and the new folders.
- [ ] **lead:** Record in the spec and the plan anything the build changed.
- [ ] **lead:** Set milestone 1 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [ ] **qa:** `npm run lint`
- [ ] **qa:** `npx tsc --noEmit`
- [ ] **qa:** `npm test`
- [ ] **qa:** `npm run build`
- [ ] **qa:** `npm run test:e2e` (with the dev server running)

## Phase 6: Manual acceptance

Only the user checks these. Use two or more browsers, one in a private window.

- [x] AC-01: Create a room
- [x] AC-02: Join with a messy code, both see each other online
- [x] AC-03: Unknown code
- [x] AC-04: Room full
- [x] AC-05: Chat order and length limits
- [x] AC-06: Reload keeps the seat and the last 50 messages
- [x] AC-07: Away, and the 2-minute grace
- [x] AC-08: Leave
- [x] AC-09: The room closes
- [x] AC-10: One seat at a time
- [x] AC-11: Join from the room's URL
- [x] AC-12: Server restart
- [x] AC-13: Chat rate limit
- [ ] AC-14: Keyboard only, online and away without color
- [ ] AC-15: 360px wide
- [ ] **user:** Commit the work. The lead then sets the spec to `Done`.
