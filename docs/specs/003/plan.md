# Plan 003: One auction

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/one-auction` |

## Context

Spec 003 sells one item by the rules, with the bid box:
- the room master starts an auction;
- the server picks an item and marks a player, who buys at the starting price if nobody offers ([clarification 01](clarification_01.md));
- the others raise, and each accepted offer restarts a 10-second countdown the server owns;
- the highest offer wins, and the money moves exactly once.

Today a room has seats, presence, chat and the room master tools, but no money, no items and no clock.

The work grows in three steps that each run on their own:
1. Money and items, so every player sees their $500.
2. An auction that opens and closes by itself. The marked player always buys at the starting price, which already proves the clock, the marking order and the sale.
3. Offers from the other players, the step with the races.

The database expert goes first in step 1. The backend developer and the frontend developer then work in parallel in each step, meeting at the event contract. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Where the rules live | `src/server/auction.ts`: plain functions for start, bid and close that take the time as an argument, like `grace.ts` and `chat.ts`. Money and items for the member list go into the one function that already builds `{ members, bans }` | Tests call them directly and control the clock. The snapshot and the broadcast can't drift apart. |
| Socket handlers | `auction:start` and `auction:bid` in `registerRoomHandlers` (`src/server/presence.ts`), next to the room master tools | One connection handler, as in specs 001 and 002. |
| Starting | One transaction with the room's row locked, the same lock as joining, leaving and the tools. In it: the room master check, the seat count, the item, and the mark. Then the auction is written to Redis with `SET NX`, so a second start finds it and gets `running` | Two clicks on Start can't open two auctions, and the mark is computed from a seat list that can't change underneath it. |
| Picking the item | One query: items with no sale in this room whose starting price is at most the richest seated player's money, then one at random with `crypto.randomInt` | The spec's "at least one seated player can pay", in one read. |
| Marking | Under the same lock, from the seated players in seat order (`joined_at`) and the room's last sale's `marked_id`. No last sale: a random player who can pay. Otherwise: the first player after the last marked one, wrapping around, who can pay. If the last marked player has left, their place is their last seat's `joined_at` | The spec's seat order with no new state. The seat index on `(room_id, joined_at)` already gives the order. |
| The running auction | A Redis hash `auction:<roomId>` (id, item, marked player, current offer, bidder, end time) and a sorted set `auction-ends` of room ids scored by end time | The hash is the live state. The sorted set lets the closer find overdue auctions, the same way the grace sweep finds expired seats. |
| Offers | One Lua script per offer: check the auction exists and hasn't ended, the bidder isn't the highest, the amount beats the current offer and fits the bidder's money; then write the offer, the new end time and the sorted set entry. The handler reads the bidder's money from `room_wallets` and passes it, with the time, as arguments. Built: the handler reads the running auction's id before the money, and the script refuses with `ended` if the id changed | Redis runs a script without interleaving, so two offers at the same moment apply one after the other. Money only changes when a sale closes, so reading it first is safe. The id check keeps an offer sent as one auction closes from reaching the next one with the money from before that sale. |
| Closing | A sweep every 250 ms, started by `server.ts` next to the grace sweep. It claims each overdue auction with a Lua script that checks the end time and marks it closing, so a late offer can't slip in after the check. Then one transaction locks the room's row, inserts the sale (primary key = the auction's id, `ON CONFLICT DO NOTHING`) and takes the price from the buyer's wallet. Built: the lock makes a sale and the last player leaving go one at a time, and a closed room sells nothing. Only after the commit does the auction leave Redis. Then `auction:state` and `room:members` go to the room | A sweep needs no timers to re-arm on every offer and no extra code on restart: overdue auctions close on its first pass. Late offers are refused by the end time, not by the sweep, so its 250 ms only delays the "Sold" message. The order of the steps makes a crash safe: a repeat finds the sale already there and changes nothing. The spec's "timer" became this sweep, and the spec now says so. |
| Wallets | `createRoom` and `takeSeat` insert the `room_wallets` row with `ON CONFLICT DO NOTHING`, in the transaction that takes the seat | $500 the first time only, and a rejoin keeps the old row. |
| Room closing | When `leaveRoom` closes a room, its auction leaves Redis without a sale | The spec: nobody is left to sell to. |
| Time on the pages | `auction:state` carries `endsAt` and `serverNow`, stamped when it's sent. The page keeps `offset = serverNow - Date.now()` and redraws the countdown about 4 times a second | A page with a wrong clock still shows the right seconds. |
| Page structure | `room-live.tsx` keeps owning the socket and holds the auction state. A new `auction-panel.tsx` shows it, with the bid box and the countdown. `chat-panel.tsx` sends `/bid` lines to the same bid function instead of `chat:send` | The same split as the member list and the chat. |
| Pending offers | `useOptimistic` in the bid box: the offer shows at once, and the server's reply or the next `auction:state` replaces it. Built: the start and the offer give up after 5 seconds with a "try again" message, which is safe because neither can apply twice | The spec's pending offer and rollback, and the roadmap's lesson. |
| Seeding the items | The lead does it, as the user asked:<br>1. A Godot script renders each card with sharp-tcg's `CardView.show_card()` and saves `public/items/<id>.webp` at 2x (360×504).<br>2. A custom Drizzle migration (`npm run db:generate -- --custom`) inserts the 34 rows, written after the DB expert's table migration so the numbers can't collide. | The pictures match the cards' own look. WebP keeps 34 pictures small in the repository. A migration seeds the development and test databases, and later production, the same way. |
| End-to-end tests | Every auction waits out a real 10-second countdown, so tests run several auctions only where an AC needs it (AC-14). Run with `--workers=2` after the dev server answers | The lessons from specs 001 and 002 about memory on this PC and a server that restarts on save. |

## Phase 0: Prerequisites

- **User:** merge spec 002 into `main` and create `feature/one-auction` from it. Done already.
- **Lead:** set the spec to `In progress`.
- **QA:** run the gates on the new branch, unchanged.

**Done when:** the gates pass on the new branch.

## Phase 1: Money and items

Every seated player has $500 and an item count, and everyone sees them. Nothing is sold yet.

- **User:** give the instructions for seeding `items`. Done: the sharp-tcg cards, with `family` and prices by rarity.
- **Database expert:** `items`, `room_wallets` and `sales` as the spec's data layer describes, with their CHECK and unique constraints. One migration, applied to the development and test databases.
- **Lead:** render the 34 card pictures into `public/items/`, and write the migration that inserts the items, once the tables exist.
- **Backend developer** (tests first):
  - The wallet row in `createRoom` and `takeSeat`.
  - `money` and `items` on each member in `room:members` and the `room:enter` snapshot.
  - Tests: $500 on the first seat, the same money after leaving and rejoining, a wallet per room.
- **Frontend developer:**
  - "$500" and "0 items" on each member's row, as text.
  - End-to-end test: two players see each other's money.

**Done when:** two players see $500 and 0 items on both rows, and a player who leaves and rejoins keeps their row.

## Phase 2: An auction that opens and closes

The room master starts an auction. The marked player opens it, the countdown runs out, and the marked player buys the item at its starting price.

- **Backend developer** (tests first):
  - `auction:start` and `auction:state` in the contract, and `auction` in the snapshot.
  - Starting: the lock, the checks and their errors, the item, the mark, the opening offer, and the Redis state.
  - The sweep, the sale transaction, and the broadcasts after it.
  - The running auction leaves Redis when its room closes.
  - Tests:
    - each start error;
    - the item: never one already sold in the room, never one nobody can pay;
    - the mark: random first, then seat order with the wrap-around, a player who can't pay skipped, and a marked player who left;
    - the sale: money and items move once, and closing twice records one sale;
    - an auction whose end passed while the server was down closes on the first sweep;
    - two starts at the same moment open one auction.
- **Frontend developer:**
  - The auction panel: **Start auction** for the room master, with "Needs 2 players" and the server's reasons.
  - The item, its starting price, "Ana opened at $100", the current offer, and the countdown with the server's offset.
  - The last sale when no auction runs.
  - The polite live region for the sale.
  - End-to-end test: the room master starts an auction, all pages show it, the countdown ends, and the marked player's money and items change on every page.

**Done when:** AC-01, AC-02, AC-06 (with the marked player as buyer), AC-12 and AC-14 pass by hand.

## Phase 2.1: No opening offer

From [clarification 01](clarification_01.md): the auction starts with no offer, and the marked player's forced bid only applies when the countdown runs out with nobody offering.

- **Lead:** the spec's rules, contract, UI and ACs.
- **Backend developer** (tests first):
  - `offer` and `bidder` become `null` in `auction:state` until the first offer.
  - The start writes no offer.
  - The close falls back to the marked player at the starting price when there's no bidder.
  - The marking order is unchanged: it still follows the last sale's `marked_id`.
- **Frontend developer:**
  - The panel shows "Ana is marked: if nobody offers, Ana buys at $100" and "No offers yet".
  - The start is announced.
  - The auction e2e is updated.

**Done when:** AC-02 and AC-06 (with no offer) pass by hand.

Phase 3 then adds the first offer at the starting price (`too_low` below it, **Bid $X** showing it) and AC-15.

## Phase 3: Offers

The other players raise, and the highest offer wins.

- **Backend developer** (tests first):
  - `auction:bid` in the contract, with every error in the spec's offers table and their extra values (the current offer, the bidder's money).
  - The Lua script, and the new end time in the sorted set.
  - Tests:
    - every refusal, in the spec's order;
    - the smallest raise of $1;
    - an offer at the end time refused with `ended`, using the clock passed in;
    - two offers at the same moment, with exactly one accepted;
    - the marked player raising after being outbid;
    - a bidder who leaves still buying;
    - a muted player bidding;
    - an offer racing the closer.
- **Frontend developer:**
  - The bid box: **Bid $X**, the amount field with its own **Bid** button, "You have the highest offer" and "You can't raise: you have $…".
  - The pending offer with `useOptimistic`, and the reason when refused.
  - `/bid 150` in the chat box, and its help line for a bad amount.
  - Offers in the polite live region.
  - Keyboard use, and the layout at 360px.
  - End-to-end tests: two players bid against each other and the highest wins; `/bid` places an offer and nothing reaches the chat; a too-low offer is refused with its reason.

**Done when:** AC-03, AC-04, AC-05, AC-07, AC-08, AC-09, AC-10, AC-11 and AC-13 pass by hand.

## Phase 4: Documentation

The lead does this phase, a piece at a time as phases finish.

- README: the new events, `src/server/auction.ts`, the three tables, the auction keys in Redis, and the sweep in "How the pieces connect".
- The spec and this plan: record anything the build changed, starting with the sweep in place of the timer.
- Roadmap: milestone 3's status.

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
- AC-05 and AC-11 use the browser console.
- AC-07 needs quick hands in the last second, in two windows side by side.
- AC-10 needs a save to `server.ts` while an auction runs.
- AC-13 needs a keyboard and the browser's device toolbar.

## Who works when

```mermaid
flowchart LR
  P0[Phase 0<br>Prerequisites] --> P1[Phase 1<br>Money and items]
  P1 --> P2[Phase 2<br>Open and close]
  P2 --> P3[Phase 3<br>Offers]
  P3 --> P5[Phase 5<br>Final gates]
  P5 --> P6[Phase 6<br>Manual acceptance]
```

In phase 1 the database expert goes first with the tables and the seed. In each phase the backend developer writes the event contract first and tells the frontend developer its shape, then writes the tests and the rules. The frontend developer builds the screens against the contract. Each phase stops for your approval before the next one starts.
