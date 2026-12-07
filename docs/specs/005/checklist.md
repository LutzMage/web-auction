# Checklist 005: Auction master in the chat

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/auction-master-in-chat` |

Owners: **user**, **lead**, **db** (database expert), **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [ ] **user:** Merge spec 004 into `main` and create `feature/auction-master-in-chat` from it.
- [ ] **user:** Give the server Claude credentials: `ant auth login`, or `ANTHROPIC_API_KEY` in `.env`.
- [ ] **lead:** Set the spec to `In progress`.
- [ ] **backend:** Install `@anthropic-ai/sdk`.
- [ ] **qa:** Run the gates on the new branch, with the new package.

## Phase 1: The reader and the eval

- [ ] **backend:** `src/server/auction-master.ts`: the cached prompt, the reading schema, the Claude call with the plan's settings, and every failure as a failed read.
- [ ] **backend:** Tests with the SDK mocked: a reading with its tokens, each failure, an answer outside the schema, the abort signal.
- [ ] **backend:** `evals/auction-master/cases.json`: at least 80 cases, about half Spanish, covering every group in the spec.
- [ ] **backend:** `evals/auction-master/run.ts` and `npm run eval`: invented offers, wrong amounts, missed offers, time per read, cache reads and cost, with a non-zero exit below the bar.
- [ ] **user:** Review the cases and approve a run.
- [ ] **backend:** Run the eval until it meets the bar, with the user's approval for each run.
- [ ] **qa:** Run the gates.
- [ ] **user:** Check AC-13 and the timing, and approve moving to phase 2.

## Phase 2: Offers from the chat

- [ ] **db:** One migration: `messages.user_id` nullable, and the `readings` table. Apply it.
- [ ] **backend:** The contract: `from` and a nullable `userId` on chat messages, and `offerFrom` and `reading` on a running auction. `lastMessages` keeps the lines.
- [ ] **backend:** The switch, the per-room arrival queue, the hold on the sale, and `placeBid` with the arrival time and the acceptance time.
- [ ] **backend:** `chat:send` reads messages, `auction:bid` waits its turn, the verdict lines, the `readings` rows, and the log lines per read and per game.
- [ ] **backend:** Tests with a fake reader: each outcome and line, messages not read, arrival order, a bid box offer waiting, the hold in the last second, a read past 3 seconds, one "can't read" line per auction, offers always the author's.
- [ ] **frontend:** Auction master lines in the chat: their color, the gavel icon and "Auction master" as text, in the live region.
- [ ] **frontend:** "Reading the last messages…" in the game panel while `reading` is true, and 360px with long lines.
- [ ] **qa:** Run the gates.
- [ ] **user:** Check AC-01 to AC-08, AC-10, AC-12 and AC-14 by hand, and approve moving to phase 3.

## Phase 3: Turn and sale lines, and undo

- [ ] **backend:** The turn and sale lines in the room's language.
- [ ] **backend:** `auction:cancel`: the contract, the offer list, the cancel Lua step, the room master check, and the cancel line.
- [ ] **backend:** Tests: cancel errors, walking back one offer at a time, no earlier offer, the countdown restart, a cancel racing an offer, the list gone after the sale, and the lines in each language.
- [ ] **frontend:** **Cancel last offer** for the room master while the offer came from the chat, with an error line if refused.
- [ ] **frontend:** Keyboard use, visible focus and 360px for the button and the game panel.
- [ ] **qa:** Run the gates.
- [ ] **user:** Check AC-09, AC-11 and AC-15 by hand.

## Phase 4: Documentation

- [ ] **lead:** README: the auction master, its switch and credentials, `npm run eval`, the new files, the `readings` table, and how a chat message becomes an offer.
- [ ] **lead:** Record in the spec and the plan anything the build changed.
- [ ] **lead:** Set milestone 5 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [ ] **qa:** `npm run lint`
- [ ] **qa:** `npx tsc --noEmit`
- [ ] **qa:** `npm test`
- [ ] **qa:** `npm run build`
- [ ] **qa:** `npm run test:e2e -- --workers=2` (with the dev server running and answering, the auction master off)

## Phase 6: Manual acceptance

Only the user checks these. Use three players (Hosty, Ana and Bruno), each in their own browser or private window, with the dev server started with `AUCTION_MASTER=on`.

- [ ] AC-01: "make it 200" is an offer
- [ ] AC-02: Jokes and talk aren't offers
- [ ] AC-03: Relative raises
- [ ] AC-04: Spanish
- [ ] AC-05: An unclear message
- [ ] AC-06: Refused offers in the chat
- [ ] AC-07: An offer in the last second
- [ ] AC-08: Messages that aren't read
- [ ] AC-09: Cancel last offer
- [ ] AC-10: Switched off, and a wrong key
- [ ] AC-11: Turn and sale lines, and a reload
- [ ] AC-12: Messages that try to give orders
- [ ] AC-13: The eval meets the bar
- [ ] AC-14: Tokens and time in the log
- [ ] AC-15: Keyboard only, and 360px wide
- [ ] **user:** Commit the work. The lead then sets the spec to `Done`.
