# Checklist 004: A full game

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/004-full-game` |

Owners: **user**, **lead**, **db** (database expert), **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [x] **user:** Merge spec 003 into `main` and create `feature/004-full-game` from it.
- [x] **lead:** Set the spec to `In progress`.
- [x] **qa:** Run the gates on the new branch, unchanged.

## Phase 1: Games and turns

- [x] **db:** One migration: `items.points`, `games` (one running per room), `game_players`, `sales.game_id` with unique (`game_id`, `item_id`), `room_wallets` dropped, and the old sales and wallets deleted. Apply it.
- [x] **backend:** `game:start`, `game:next` and `game:state` in the contract, `game` in the snapshot, and `auction:start` removed.
- [x] **backend:** Starting a game: the room lock, the checks and errors, $800 per seated player, and turn 1.
- [x] **backend:** Turns: a card unsold in the game, marks across the game, the break in `turn-starts`, the sweep starting turns, and `game:next`.
- [x] **backend:** Money, offers and sales from `game_players`. A lost break seeded when the server starts.
- [x] **backend:** Tests: start and next errors, $800 each, a card once per game, the break, Next card, two Next cards at once, a break overdue after a restart, a lost break.
- [x] **frontend:** The game panel: **Start game** and "Needs 2 players", the turn line, the break countdown, and **Next card** for the room master.
- [x] **frontend:** Money on member rows only during a game.
- [x] **frontend:** End-to-end test: start a game, a card sells, and Next card starts turn 2 on every page.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-01, AC-02 and AC-03 by hand, and approve moving to phase 2.

## Phase 2: Points and the winner

- [x] **backend:** Scoring with family bonuses, and points, cards per family and status on each member.
- [x] **backend:** Active players for marks, offers (`not_playing`) and the end rule.
- [x] **backend:** The end in the sale's transaction: scores, places, ties, `finished`, and the results in `game:state`.
- [x] **backend:** Tests: scoring, done at 4 cards, out of money, `not_playing`, the end, the ranking and ties, ending twice, a second game.
- [x] **frontend:** Points, cards per family, and the "Done" and "Out of money" tags.
- [x] **frontend:** The lines that replace the bid box for a player who can't bid.
- [x] **frontend:** The results ranking, "Winner", the tie on money, and the screen-reader lines.
- [x] **frontend:** End-to-end test: a 2-player game to the end, its results on every page, and a second game.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-04, AC-05, AC-06, AC-07, AC-08 and AC-13 by hand, and approve moving to phase 3.

## Phase 3: Leaving, bans, late arrivals and restarts

- [x] **backend:** Watchers, coming back to a seat, a ban out of the ranking, the end rule after a leave or ban during a break, and an abandoned game.
- [x] **backend:** Tests: each of those, a leave during an auction that ends the game at the sale, a restart during a turn and during a break.
- [x] **frontend:** The "Watching" tag and its line, and banned players out of the results.
- [x] **frontend:** Keyboard use and 360px for every new control and for the results.
- [x] **frontend:** End-to-end test: a player who joins during a game watches, then plays the next one.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-09, AC-10, AC-11, AC-12 and AC-14 by hand.

## Phase 4: Documentation

- [x] **lead:** README: the game events, `game.ts` and `scoring.ts`, the new tables, the `turn-starts` key and the game loop.
- [x] **lead:** Record in the spec and the plan anything the build changed.
- [x] **lead:** Set milestone 4 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [x] **qa:** `npm run lint`
- [x] **qa:** `npx tsc --noEmit`
- [x] **qa:** `npm test`
- [x] **qa:** `npm run build`
- [x] **qa:** `npm run test:e2e -- --workers=2` (with the dev server running and answering)

## Phase 6: Manual acceptance

Only the user checks these. Use three players (Hosty, Ana and Bruno), each in their own browser or private window, and a fourth for AC-10.

- [x] AC-01: Only the room master can start a game
- [x] AC-02: Starting a game
- [x] AC-03: The break and Next card
- [x] AC-04: Points and family bonuses
- [x] AC-05: Done at 4 cards
- [x] AC-06: Out of money
- [x] AC-07: The end and the ranking
- [x] AC-08: Results after a reload and a restart
- [x] AC-09: A restart during a turn and a break
- [x] AC-10: Joining during a game
- [x] AC-11: Leaving and coming back
- [x] AC-12: A ban during a game
- [x] AC-13: A second game starts fresh
- [x] AC-14: Keyboard only, and 360px wide
- [x] **user:** Commit the work. The lead then sets the spec to `Done`.
