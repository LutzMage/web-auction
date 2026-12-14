# Checklist 005: Auction master in the chat

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/auction-master-in-chat` |

Owners: **user**, **lead**, **db** (database expert), **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [x] **user:** Merge spec 004 into `main` and create `feature/auction-master-in-chat` from it.
- [x] **user:** Install Strata on Windows and add its `control\bin` folder to PATH, check Inkling-2-Mini SQ-10 at 8K with `--plan`, start it with `--access local` and a key, open the tunnel with `cloudflared` in WSL, and put the tunnel's address and the key in `.env` (`AUCTION_MASTER_URL`, `AUCTION_MASTER_KEY`). (All done but the tunnel: Cloudflare refused a quick tunnel with a 429 on 2026-12-13, so `.env` points at `http://localhost:8080` for now.)
- [x] **lead:** Set the spec to `In progress`.
- [x] **backend:** One read through the tunnel with `curl`: the key's header, a request without the key refused, thinking off, whether `response_format` is honored, what `usage` reports, and the time. Record it in the plan. (Done on localhost; findings in the plan.)
- [x] **qa:** Run the gates on the new branch.

## Phase 1: The reader and the eval

- [x] **backend:** `src/server/auction-master.ts`: the fixed prompt prefix, the reading schema, the call to Strata with the plan's settings, and every failure as a failed read.
- [x] **backend:** Tests with `fetch` mocked: a reading with its tokens, each failure, an answer outside the schema, the abort signal.
- [x] **backend:** `evals/auction-master/cases.json`: at least 80 cases, about half Spanish, covering every group in the spec.
- [x] **backend:** `evals/auction-master/run.ts` and `npm run eval`: a warm-up read first, then invented offers, wrong amounts, missed offers, time per read and tokens, with a non-zero exit below the bar.
- [x] **user:** Review the cases, and keep Strata running for the runs.
- [x] **backend:** Run the eval until it meets the bar. Move to the next model only with the user's OK.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-13 and the timing, and approve moving to phase 2.

## Phase 2: Offers from the chat

- [x] **db:** One migration: `messages.user_id` nullable, and the `readings` table. Apply it.
- [x] **backend:** The contract: `from` and a nullable `userId` on chat messages, and `offerFrom` and `reading` on a running auction. `lastMessages` keeps the lines.
- [x] **backend:** The switch, the warm-up read at game start, the per-room arrival queue, the hold on the sale, and `placeBid` with the arrival time and the acceptance time.
- [x] **backend:** `chat:send` reads messages, `auction:bid` waits its turn, the verdict lines, the `readings` rows, and the log lines per read and per game.
- [x] **backend:** Tests with a fake reader: each outcome and line, messages not read, arrival order, a bid box offer waiting, the hold in the last second, a read past 3 seconds, one "can't read" line per auction, offers always the author's.
- [x] **frontend:** Auction master lines in the chat: their color, the gavel icon and "Auction master" as text, in the live region.
- [x] **frontend:** "Reading the last messages…" in the game panel while `reading` is true, and 360px with long lines.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-01 to AC-08, AC-10, AC-12 and AC-14 by hand, and approve moving to phase 3.

## Phase 3: Turn and sale lines, and undo

- [x] **backend:** The turn and sale lines in the room's language.
- [x] **backend:** `auction:cancel`: the contract, the offer list, the cancel Lua step, the room master check, and the cancel line.
- [x] **backend:** Tests: cancel errors, walking back one offer at a time, no earlier offer, the countdown restart, a cancel racing an offer, the list gone after the sale, and the lines in each language.
- [x] **frontend:** **Cancel last offer** for the room master while the offer came from the chat, with an error line if refused.
- [x] **frontend:** Keyboard use, visible focus and 360px for the button and the game panel.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-09, AC-11 and AC-15 by hand.

## Phase 4: Documentation

- [ ] **lead:** README: the auction master, its switch, Strata and its tunnel, `npm run eval`, the new files, the `readings` table, and how a chat message becomes an offer.
- [ ] **lead:** Record in the spec and the plan anything the build changed.
- [ ] **lead:** Set milestone 5 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [ ] **qa:** `npm run lint`
- [ ] **qa:** `npx tsc --noEmit`
- [ ] **qa:** `npm test`
- [ ] **qa:** `npm run build`
- [ ] **qa:** `npm run test:e2e -- --workers=2` (with the dev server running and answering, the auction master off)

## Phase 6: Manual acceptance

Only the user checks these. Use three players (Hosty, Ana and Bruno), each in their own browser or private window, with the dev server started with `AUCTION_MASTER=on` and Strata running with its tunnel.

- [x] AC-01: "make it 200" is an offer
- [x] AC-02: Jokes and talk aren't offers
- [x] AC-03: Relative raises
- [x] AC-04: Spanish
- [x] AC-05: An unclear message
- [x] AC-06: Refused offers in the chat
- [x] AC-07: An offer in the last second
- [x] AC-08: Messages that aren't read
- [x] AC-09: Cancel last offer
- [x] AC-10: Switched off, a wrong key, and Strata stopped
- [x] AC-11: Turn and sale lines, and a reload
- [x] AC-12: Messages that try to give orders
- [x] AC-13: The eval meets the bar
- [x] AC-14: Tokens and time in the log
- [x] AC-15: Keyboard only, and 360px wide
- [ ] **user:** Commit the work. The lead then sets the spec to `Done`.
