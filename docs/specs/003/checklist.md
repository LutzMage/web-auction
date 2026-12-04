# Checklist 003: One auction

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/one-auction` |

Owners: **user**, **lead**, **db** (database expert), **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [x] **user:** Merge spec 002 into `main` and create `feature/one-auction` from it.
- [x] **lead:** Set the spec to `In progress`.
- [x] **qa:** Run the gates on the new branch, unchanged.

## Phase 1: Money and items

- [x] **user:** Give the instructions for seeding `items`.
- [x] **db:** Add `items` (with `family`), `room_wallets` and `sales` with their constraints. Generate and apply the migration.
- [x] **lead:** Render the 34 card pictures from sharp-tcg into `public/items/<id>.webp`.
- [x] **lead:** A custom migration that inserts the 34 items, with prices by rarity.
- [x] **backend:** The wallet row with $500 in `createRoom` and `takeSeat`, created once per player per room.
- [x] **backend:** `money` and `items` on each member in `room:members` and the `room:enter` snapshot.
- [x] **backend:** Tests: $500 on the first seat, the same money after leaving and rejoining, a wallet per room.
- [x] **frontend:** Money and item count on each member's row, as text.
- [x] **frontend:** End-to-end test: two players see each other's money.
- [x] **qa:** Run the gates.
- [x] **user:** Check the money and items on the member list by hand, and approve moving to phase 2.

## Phase 2: An auction that opens and closes

- [x] **backend:** `auction:start` and `auction:state` in the contract, and `auction` in the snapshot.
- [x] **backend:** Starting: the room lock, the checks and errors, the item, the mark, the opening offer, the Redis state.
- [x] **backend:** The closing sweep, the sale transaction, and the broadcasts after it.
- [x] **backend:** The auction leaves Redis without a sale when its room closes.
- [x] **backend:** Tests: start errors, the item choice, the marking order, the sale once, closing twice, an auction overdue after a restart, two starts at once.
- [x] **frontend:** The auction panel with **Start auction** for the room master, its disabled state and the server's reasons.
- [x] **frontend:** The item, "… opened at $…", the current offer, and the countdown with the server's offset.
- [x] **frontend:** The last sale when no auction runs, and the sale in a polite live region.
- [x] **frontend:** End-to-end test: start an auction, the countdown ends, and the marked player buys on every page.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-01, AC-02, AC-06, AC-12 and AC-14 by hand, and approve moving to phase 3.

## Phase 3: Offers

- [ ] **backend:** `auction:bid` in the contract, with every error and its extra values.
- [ ] **backend:** The offer Lua script and the new end time.
- [ ] **backend:** Tests: every refusal in order, the $1 raise, an offer at the end time, two offers at once, the marked player raising again, a bidder who leaves, a muted bidder, an offer racing the closer.
- [ ] **frontend:** The bid box: **Bid $X**, the amount field, and its states.
- [ ] **frontend:** The pending offer with `useOptimistic`, and the reason when refused.
- [ ] **frontend:** `/bid` in the chat box, and its help line.
- [ ] **frontend:** Offers in the polite live region, keyboard use, and 360px.
- [ ] **frontend:** End-to-end tests: a bidding war, `/bid`, and a refused offer.
- [ ] **qa:** Run the gates.
- [ ] **user:** Check AC-03, AC-04, AC-05, AC-07, AC-08, AC-09, AC-10, AC-11 and AC-13 by hand.

## Phase 4: Documentation

- [ ] **lead:** README: the new events, `src/server/auction.ts`, the three tables, the Redis keys and the sweep.
- [ ] **lead:** Record in the spec and the plan anything the build changed, starting with the sweep in place of the timer.
- [ ] **lead:** Set milestone 3 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [ ] **qa:** `npm run lint`
- [ ] **qa:** `npx tsc --noEmit`
- [ ] **qa:** `npm test`
- [ ] **qa:** `npm run build`
- [ ] **qa:** `npm run test:e2e -- --workers=2` (with the dev server running and answering)

## Phase 6: Manual acceptance

Only the user checks these. Use three players (Hosty, Ana and Bruno), each in their own browser or private window.

- [x] AC-01: Only the room master can start an auction
- [x] AC-02: Starting an auction
- [ ] AC-03: A raise with the button
- [ ] AC-04: `/bid` in the chat
- [ ] AC-05: Refused offers
- [x] AC-06: The sale
- [ ] AC-07: Bidding in the last second
- [ ] AC-08: A muted player bids
- [ ] AC-09: Reloading, rejoining, and a bidder who leaves
- [ ] AC-10: A restart during an auction
- [ ] AC-11: A late offer
- [x] AC-12: Items sell once, and running out
- [ ] AC-13: Keyboard only, and 360px wide
- [x] AC-14: The marking order
- [ ] **user:** Commit the work. The lead then sets the spec to `Done`.
