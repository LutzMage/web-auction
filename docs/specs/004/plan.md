# Plan 004: A full game

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/004-full-game` |

## Context

Spec 004 turns spec 003's single auction into a game:
- the room master starts a game, and every seated player gets $800;
- the server runs turns, each one a spec 003 auction, with a 30-second break between them that the room master can cut short;
- cards score points by rarity plus a family bonus, a player stops at 4 cards, and the game ends when fewer than 2 players can still play;
- the results are saved, and the game survives restarts.

Today a room runs one auction at a time, started by hand, with money per room. The work grows in three steps that each run on their own:
1. **Games and turns:** a game starts, turns follow with breaks, and money belongs to the game. It ends only when no turn can start.
2. **Points and the winner:** scoring, the 4-card limit, players out of money, the end rule and the saved results.
3. **Leaving, bans, late arrivals and restarts:** the edges of a running game.

The database expert goes first in step 1 with every table change in one migration. The backend developer and the frontend developer then work in parallel in each step, meeting at the event contract. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Where the rules live | `src/server/game.ts`: plain functions for starting a game, starting a turn, deciding what comes after a sale, a leave or a ban, and ending the game. They take the time as an argument, like `auction.ts`. Scoring is a pure function in `src/server/scoring.ts` | Tests drive a whole game with the clock in their hands. Scoring is tested apart from the database. |
| One migration | The DB expert writes every table change in one migration: `items.points` filled from the starting price, `games` with a partial unique index for one running game per room, `game_players`, `sales.game_id` with unique (`game_id`, `item_id`), and `room_wallets` dropped. The old sales and wallets are deleted first. Built as `0006_full_game.sql`, plus `0007_games_room_started_index.sql`: an index on `games` (`room_id`, `started_at`) for a room's last game, added after review | Migrations are numbered, so one owner and one file avoids collisions. Spec 004 approves deleting the development data from spec 003. |
| Which game is running | The `games` row with `status = 'running'` is the truth. Redis holds only what changes by the second: the running auction (spec 003's keys) and the break, a sorted set `turn-starts` of room ids scored by when the next turn starts | The same split as spec 003: PostgreSQL for what must last, Redis for the clock. A restart finds the game in the database and its timing in Redis. |
| Starting a turn | `startAuction` becomes the turn start. It no longer checks the room master, picks a card unsold in the game, and marks among the active players. `game:start` and `game:next` check the room master under the room's lock, then start a turn. Built as `startTurnIn` in `game.ts`, which picks the card and the mark and calls `openAuction` in `auction.ts`. `cardsLeft` counts the card up for auction, so turn 1 shows 34 | The item and mark logic from spec 003 stays in one place. |
| After a sale | The sale transaction from spec 003 also decides what comes next. With fewer than 2 active players, it ends the game in the same transaction and writes the scores and places. Otherwise, after the commit, the room goes into `turn-starts` 30 seconds ahead, in the same Lua step that removes the auction | The sale and the end can't come apart: a game never ends without its last sale, or sells after it ended. |
| The break | The 250 ms auction sweep also claims overdue rooms in `turn-starts` with `ZREM` (built as `sweepGames` and `startGameSweep`, replacing the auction sweep's names), and only the call that removed the entry starts the turn. `game:next` removes the entry the same way | Two clicks on **Next card**, or a click racing the sweep, start one turn. |
| A lost break | When the server starts, it gives every running game that has neither an auction nor a break a break that ends at once, like `seedGrace` does for seats | A crash between the sale's commit and the break's write would otherwise leave a game with nothing to do. |
| Active players | One query: the game's players who hold a seat, aren't banned, have fewer than 4 sales in the game, and have at least the cheapest unsold card's starting price. Marks, the end rule and offers all use it | One definition of who can play, so the mark, the bid check and the end can't disagree. |
| Offers | `placeBid` gains `not_playing` right after `no_seat`, using the same query. The bidder's money comes from `game_players` | The spec's order of checks, with one new step. |
| Leaves and bans | `leaveRoom` and `banMember` run the end rule when they happen during a break. During an auction the rule waits for the sale. A ban sets `game_players.banned`. When a room closes, its game becomes `abandoned`, its auction and break leave Redis, and no results are written. As built, the rule runs in the shared leave path (`leaveRoomIn`), so a seat freed by the grace sweep runs it too, and a ban sets `banned` before the leave. The break and the auction leave Redis after the commit (`afterLeave`), so a failed commit can't leave a running game with neither. Every freed seat broadcasts `game:state`, `auction:state` and `room:members` | A leave during an auction can't end the game under the auction's feet, and the sale decides right after. |
| What pages see | `game:state` is built by one function for the broadcast and the snapshot, like `auctionState`. The member builder adds each member's game money, cards, points, cards per family and status. As built, `points`, `families` (with each bonus) and `status` replace the member's `items` count, and results carry `decidedByMoney` | The snapshot and the broadcasts can't drift apart, as in specs 002 and 003. |
| Page structure | `auction-panel.tsx` becomes part of a game panel that adds **Start game**, the turn line, the break with **Next card**, the reasons a player can't bid, and the results. `room-live.tsx` keeps owning the socket and holds the game state. As built, the file kept its name and holds the whole game panel, and `game-text.ts` writes cards per family and the game over line. **Start game** and **Next card** wait 5 seconds for an answer | The same split as the member list, the chat and the auction. |
| End-to-end tests | A game with 2 players ends after one player's 4th card, so a test plays about 4 turns and skips breaks with **Next card**. Auctions still wait out their real 10 seconds. Run with `--workers=2` after the dev server answers. Built as `e2e/game.spec.ts` (a whole game in about 50 seconds) and `e2e/late.spec.ts` (joining during a game, and leaving and coming back) | A whole game in about a minute, without a test clock in the server. |
| Test Redis | Added in phase 1: `vitest.global-setup.ts` empties Redis database 1 before each run, and refuses any other database | Entries left by earlier runs expired, and the first sweep of the next run worked through hundreds of them, timing a test out. |

## Phase 0: Prerequisites

- **User:** merge spec 003 into `main` and create `feature/004-full-game` from it. Done already.
- **Lead:** set the spec to `In progress`.
- **QA:** run the gates on the new branch, unchanged.

**Done when:** the gates pass on the new branch.

## Phase 1: Games and turns

A game starts, and turns follow with breaks until no turn can start. Money belongs to the game. No points yet.

- **Database expert:** the one migration from the decisions table, applied to the development and test databases.
- **Backend developer** (tests first):
  - `game:start`, `game:next` and `game:state` in the contract. Add `game` to the snapshot, and remove `auction:start`.
  - Starting a game: the room lock, the room master check, 2 seated players, the `games` row, a `game_players` row with $800 for each seated player, and turn 1.
  - Turns: a card unsold in the game, marks in seat order across the game, the break in `turn-starts` after each sale, the sweep starting overdue turns, and `game:next`.
  - Money and the member list from `game_players`. Offers and sales use the game's money.
  - For this phase only, the game finishes without results when no turn can start.
  - Tests:
    - each `game:start` and `game:next` error;
    - $800 per player;
    - a card sells once per game;
    - the break and **Next card**;
    - two **Next card** presses, or one racing the sweep, start one turn;
    - a break overdue after a restart;
    - a lost break seeded at start.
- **Frontend developer:**
  - The game panel: **Start game** with "Needs 2 players"; "Turn 3 · 32 cards left"; the break with "Next card in 23 s" and the room master's **Next card**.
  - Member rows show money only during a game.
  - End-to-end test: start a game, the first card sells, and **Next card** starts turn 2 on every page.

**Done when:** AC-01, AC-02 and AC-03 pass by hand.

## Phase 2: Points and the winner

Cards score, players stop at 4 cards or when out of money, and the game ends with saved results.

- **Backend developer** (tests first):
  - The scoring function, and points, cards per family and each member's status on the member list.
  - The active-player query for marks, offers (`not_playing`) and the end rule.
  - The end in the sale's transaction: scores, places, the tie on money, shared places, and `finished`. `game:state` carries the results.
  - Tests:
    - scoring with every family bonus;
    - a player with 4 cards is done and never marked;
    - a player out of money;
    - `not_playing`;
    - the game ends after the sale that leaves fewer than 2 active players;
    - the ranking, a tie on points, a shared place;
    - ending twice writes once;
    - a second game starts fresh.
- **Frontend developer:**
  - Points and cards per family on each row, and the "Done" and "Out of money" tags.
  - The lines that replace the bid box for a player who can't bid.
  - The results ranking, with "Winner" and the tie on money.
  - The screen-reader lines for turns, breaks and the end.
  - End-to-end test: a 2-player game played to the end, its results on every page, and a second game starting fresh.

**Done when:** AC-04, AC-05, AC-06, AC-07, AC-08 and AC-13 pass by hand.

## Phase 3: Leaving, bans, late arrivals and restarts

- **Backend developer** (tests first):
  - Watchers: a seated player not in the running game is never marked, and their offers get `not_playing`.
  - A player who comes back to their seat is in the game again, with their money and cards.
  - A ban sets `banned`, takes the player out of the ranking, and runs the end rule.
  - A leave during a break runs the end rule.
  - A room that closes makes its game `abandoned`.
  - Tests:
    - each of the above;
    - a leave during an auction that ends the game at the sale;
    - a restart during a turn and during a break.
- **Frontend developer:**
  - The "Watching" tag, and the line "You joined during a game. You'll play the next one".
  - Banned players don't show in the results.
  - Keyboard use and 360px for every new control and for the results.
  - End-to-end test: a player who joins during a game watches, then plays the next one.

**Done when:** AC-09, AC-10, AC-11, AC-12 and AC-14 pass by hand.

## Phase 4: Documentation

The lead does this phase, a piece at a time as phases finish.

- README: the game events, `src/server/game.ts` and `scoring.ts`, the new tables, the `turn-starts` key, and the game loop in "How the pieces connect".
- The spec and this plan: record anything the build changed.
- Roadmap: milestone 4's status.

## Phase 5: Quality gates

QA runs every gate at the end of each phase, and once more over the whole branch:

| Gate | Command |
| --- | --- |
| Lint | `npm run lint` |
| Types | `npx tsc --noEmit` |
| Unit and integration tests | `npm test` |
| Build | `npm run build` |
| End-to-end tests | `npm run test:e2e -- --workers=2` (with the dev server running and answering) |

Failures go to the owner of the failing file.

## Phase 6: Manual acceptance

You check AC-01 to AC-14 from the spec, by hand, with three players in separate browsers or private windows. No agent runs this phase.
- A whole game with three players takes a while. Pressing **Next card** shortens the breaks.
- AC-05 uses the browser console.
- AC-09 needs a save to `server.ts` during a turn and during a break.
- AC-10 needs a fourth window.
- AC-14 needs a keyboard and the browser's device toolbar.

## Who works when

```mermaid
flowchart LR
  P0[Phase 0<br>Prerequisites] --> P1[Phase 1<br>Games and turns]
  P1 --> P2[Phase 2<br>Points and the winner]
  P2 --> P3[Phase 3<br>Leaving, bans, restarts]
  P3 --> P5[Phase 5<br>Final gates]
  P5 --> P6[Phase 6<br>Manual acceptance]
```

In phase 1 the database expert goes first with the migration. In each phase the backend developer writes the event contract first and tells the frontend developer its shape, then writes the tests and the rules. The frontend developer builds the screens against the contract. Each phase stops for your approval before the next one starts.
