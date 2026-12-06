# Spec 004: A full game

| Author | Spec ID | Status | Branch | Last Updated |
| --- | --- | --- | --- | --- |
| Camilo C. Pacheco | 004 | Done | `feature/004-full-game` | 2026-12-05 |

## Summary

The room master starts a game, and the server plays it from the first turn to the winner. Each turn auctions one card with the rules of [spec 003](../003/spec.md). A short break follows each turn, which the room master can cut short. Every player starts with $800 and stops after 4 cards. Cards score points by rarity, with a bonus for several of one family. The game ends when fewer than two players can still play, the highest score wins, and the results are saved. This is [milestone 4 of the roadmap](../../roadmap.md#4-a-full-game). Its lessons are the game loop as a state machine, game state that survives restarts, and a transaction for the final results.

## Rules

These settle the intent's open questions for a game. Spec 003's auction rules still apply to each turn: the mark, the offers, the countdown, the forced bid and the sale.

### Starting a game

- Only the **room master** can start a game, with **Start game**, and only with at least **2 players seated**. One game runs in a room at a time.
- **Every seated player joins the game** with **$800**, no cards and no points. Money belongs to the game: a new game starts everyone at $800 again, whatever the last game left.
- **All 34 cards** are up for sale in every game. A card sells once per game, not once per room.
- The **first turn starts at once**.

### Turns

```mermaid
stateDiagram-v2
  [*] --> NoGame
  NoGame --> Auction: Room master presses Start game
  Auction --> Break: The countdown ends and the card sells
  Break --> Auction: Room master presses Next card, or 30 seconds pass
  Auction --> Finished: After the sale, fewer than 2 players can still play
  Break --> Finished: A player leaves or is banned, and fewer than 2 can still play
  Finished --> Auction: Room master presses Start game again
```

- **A turn** is one auction, run as in spec 003. The server picks a card that hasn't sold in this game and that at least one active player can pay. It marks an active player who can pay its starting price: at random on the first turn, then in seat order after the last marked player.
- **The break.** After each sale comes a **30-second break**. The next turn starts by itself when it ends. The room master can start it sooner with **Next card**.
- **Who can play.** Only **active players** are marked and can bid. A player is active when they are in the game, hold a seat, have fewer than 4 cards, and can pay the starting price of at least one unsold card. A player can stop being active in four ways:
  - **Done:** they have **4 cards**. Their collection is complete, and they watch the rest of the game.
  - **Out of money:** they can't pay any unsold card's starting price. That's permanent: money only goes down, and prices don't change.
  - **Away from their seat:** they left, or their seat's grace ran out. See [Leaving, bans and late arrivals](#leaving-bans-and-late-arrivals).
  - **Banned:** they're out of the game for good.
- **The end.** The game ends as soon as **fewer than 2 players are active**: after a sale, or when someone leaves or is banned during a break. Cards can't run out first. At most 6 players × 4 cards = 24 of the 34 cards can sell.

### Points

| Rarity | Starting price | Points |
| --- | --- | --- |
| C | $40 | 20 |
| B | $70 | 40 |
| A | $100 | 60 |
| S | $140 | 80 |

- **Card points:** each card scores its rarity's points.
- **Family bonus:** owning several cards of one family adds a bonus for that family.

  | Cards of one family | Bonus |
  | --- | --- |
  | 2 | +20 |
  | 3 | +50 |
  | 4 | +100 |

- **A player's score** is their card points plus every family's bonus. Example: Sokrig A, Sokrig A, Sokrig B and Konigia S score 60 + 60 + 40 + 80 = 240, plus +50 for three Sokrig cards, for 290 in all.
- Points show as the game goes, so everyone can see who's ahead.

### The winner

- The **highest score wins**. A tie goes to the player with **more money left**. A tie on both shares the place.
- **The ranking includes everyone who played**, including players who left. Banned players are not ranked.
- The results are saved when the game ends, in the same transaction that marks it finished.

### Leaving, bans and late arrivals

- **Leaving:** a player whose seat frees keeps their money, cards and points in the game. If they take a seat again before it ends, they're back in. While they're away they aren't marked, and their offers stay binding as in spec 003.
- **A ban** takes the player out of the game for good. Their cards stay sold, and they're not ranked. If they're unbanned and come back during the same game, they watch.
- **Joining during a game:** the player takes a seat and **watches**. They aren't marked and can't bid, and they join the next game.
- **The room master** changes as in spec 002, and the game goes on.
- **The room closes:** if the last seat frees during a game, the game ends without a winner and is saved as abandoned. In practice that only happens during an auction: during a break, the leave that leaves one player has already ended the game with results.
- **A known gap:** a leave in the instant between a sale being saved and its auction leaving Redis still sees the auction, so the game ends at the next turn start (**Next card**, or within 30 seconds) instead of at once.

## Data layer

Owned by the DB expert. Amounts are whole dollars.

| Table | Change | Why |
| --- | --- | --- |
| `items` | Gains `points` (more than 0), filled by rarity: 20, 40, 60, 80 | Points are data, like prices. The migration fills them from the starting price, which already follows rarity. |
| `games` | New: `id`, `room_id` → `rooms`, `status` (`running`, `finished` or `abandoned`), `started_at`, `ended_at`. At most one `running` game per room | Where a game is the source of truth, and the place results hang from. A partial unique index enforces one running game per room. |
| `game_players` | New: `game_id` → `games`, `user_id` → `users`, `money` (default 800, 0 or more), `banned`, and when the game ends `points` and `place`. Primary key (`game_id`, `user_id`) | Each player's money in a game, and their result. It replaces `room_wallets`, because money now belongs to a game. |
| `sales` | Gains `game_id` → `games`. Unique (`game_id`, `item_id`) replaces unique (`room_id`, `item_id`) | A card sells once per game. Who owns what in a game, and the game's last sale for the mark, come from this table. |
| `room_wallets` | Removed | Replaced by `game_players`. |

- **Old data:** the wallets and sales from spec 003 belong to no game. The migration deletes them. It's development data only.
- **Migrations:** `0006_full_game.sql` makes every change above. `0007_games_room_started_index.sql` adds an index on `games` (`room_id`, `started_at`) for a room's last game, which every snapshot and game broadcast reads.
- **Live state stays in Redis**, as in spec 003:
  - the running auction (`auction:<roomId>` and `auction-ends`);
  - the break: the sorted set `turn-starts` of room ids scored by when the next turn starts, so the sweep finds overdue breaks the same way it finds overdue auctions.
- **What's derived, not stored:**
  - **Card points and bonuses** come from `items.points` and the game's sales. Only the final score is stored, with the results.
  - **Whether a player is active** comes from their seat, their sales in the game and their money.

## Technologies and real-time events

- **The game loop is a state machine** (the diagram above). PostgreSQL holds which game is running. Redis holds the running auction or the break's end time. Plain functions in `game.ts` decide what comes next after each sale, leave or ban: another break, or the end. They run inside the transaction of the sale or the leave, and tests call them directly with the clock passed in, like `auction.ts`.
- **The sweep that closes auctions** also starts overdue turns. It claims a break with `ZREM`, like **Next card**, so only one of them starts the turn. After a restart, its first pass starts a turn whose break ended while the server was down. A running auction closes on that pass too, as in spec 003. When the server starts, a running game with neither an auction nor a break (a crash between a sale and its break) gets a break that ends at once. No game state lives only in memory.
- **The end of the game is one transaction.** With the room's row locked, it computes every player's score and place, writes them, and marks the game `finished`. The lock is the same one joining, leaving, the room master tools and starting take. A repeat finds the game already finished and does nothing.
- **Scoring** is a pure function from a player's cards to their points: card points plus family bonuses. It's tested on its own.
- **The break on the pages** works like the countdown: the server sends when the next turn starts and its own time, and each page corrects for its clock's offset.

New and changed events (in `src/lib/events.ts`):

| Event | Direction | Payload | Reply |
| --- | --- | --- | --- |
| `game:start` | client → server | none | `ok`, or an error: `not_master`, `running`, `too_few_players` |
| `game:next` | client → server | none | `ok`, or an error: `not_master`, `no_break` |
| `game:state` | server → room | No game (also when the last game was abandoned); or the running game (turn number, cards left counting the card up for auction, the break's end and the server's time during a break); or the last game's results, ordered by place then name (each player's place, name, points, cards by family with each family's bonus, money left, and `decidedByMoney` when money settled a tie on points) | |
| `auction:start` | removed | | Turns start auctions now |
| `auction:bid` | unchanged | | Gains the error `not_playing`, checked right after `no_seat`: no game is running, or the bidder isn't an active player in it (watching, done, out of money or banned) |
| `room:members` | server → room | Each member's `items` count is replaced by the running game's `money`, `points`, cards per family (`families`: family, count and bonus, most cards first) and status: `playing`, `done`, `out` or `watching`. With no game all four are `null`; a watcher has only the status | |
| `room:enter` | client → server | unchanged | The snapshot gains `game`, the same shape as `game:state` |

- Every start, turn, sale, break, end and freed seat broadcasts `game:state`, `auction:state` and `room:members`, in that order. `auction:state` keeps its spec 003 shape.

## UI behavior

### The game panel

The auction panel becomes the game panel, above the chat.

- **No game running:**
  - The last game's results, if there was one.
  - The room master sees **Start game**. With fewer than 2 seated players it's disabled with "Needs 2 players".
- **During a turn:**
  - "Turn 3 · 32 cards left" above the auction.
  - The auction as in spec 003.
- **During the break:**
  - The last sale ("Sold: Tiger Queen to Ana for $160").
  - "Next card in 23 s", counting down with the server's offset.
  - The room master sees **Next card**.
- **A refused Start game or Next card** shows why next to the button: "A game is already running.", "Needs 2 players.", "The next card is already on its way." or "Only the room master can do that.". With no answer within 5 seconds: "Couldn't reach the server. Try again.".
- **Players who can't bid** see why instead of the bid box. Each line replaces the bid box:
  - "You have 4 cards: you're done for this game"
  - "You can't pay for any card left"
  - "You joined during a game. You'll play the next one"
- **The results** when a game ends:
  - A ranking: place, name, points, cards per family with each family's bonus, and money left.
  - The winner, or the players sharing first place, stand out with text as well as color: "Winner".
  - A tie decided by money says so.
- **Screen readers** hear, in the polite live region:
  - "Turn 4: Wolf Tracker is up at $100. Ana is marked"
  - "Next card in 30 seconds"
  - "Game over. Ana wins with 290 points"

  The break's countdown isn't announced every second.

### Members

- **During a game**, each row shows:
  - money, points ("290 pts") and cards per family ("Sokrig 3 · Konigia 1");
  - a tag when the player isn't playing: "Done", "Out of money" or "Watching", as text.
- **With no game running**, rows show neither money nor points. The results show the last game.

### Keyboard and small screens

- **Start game** and **Next card** work with the keyboard alone, with visible focus.
- At 360px nothing scrolls sideways. The results ranking fits without a table that scrolls.

## Security

- **`game:start` and `game:next`** check from the database, with the room's row locked, that the caller is the room master. These are the same lock and check as the spec 002 tools and spec 003's start.
- **Only active players can bid.** The server checks the bidder's place in the game from its own state, whatever the page shows.
- **Results are written only by the server**, once, in the transaction that ends the game. Nothing a client sends sets points, places or money.
- **Every payload is checked with Zod.** The new events carry none.
- **A refused event** changes nothing and tells only the sender.

## Acceptance criteria

Use three players, each in their own browser or private window: Hosty (the room master), Ana and Bruno, seated in that order.

- **AC-01:** Only Hosty sees **Start game**. While Hosty is alone, it's disabled and says "Needs 2 players".
- **AC-02:** With Ana and Bruno seated, Hosty starts a game. All three rows show $800, 0 points and no cards, and the first turn's auction starts at once with "Turn 1 · 34 cards left".
- **AC-03:** When a turn's card sells, everyone sees the break counting down from 30. Ana and Bruno have no **Next card** button. Hosty presses it, and the next turn starts for everyone. In the next break, nobody presses it, and the turn starts by itself after 30 seconds.
- **AC-04:** Every sale adds the card's points to the buyer: 20, 40, 60 or 80 by rarity. A second card of the same family adds +20, a third raises the bonus to +50, and a fourth to +100. The rows show the points and the cards per family.
- **AC-05:** A player who buys their 4th card shows "Done". They're never marked again, their bid box says they're done, and an offer from their browser console is refused with `not_playing`.
- **AC-06:** A player who can't pay any card left shows "Out of money" and is never marked again.
- **AC-07:** When fewer than 2 players can still play, the game ends. Everyone sees the ranking:
  - points, cards per family with their bonuses, and money left;
  - the winner marked "Winner";
  - a tie on points goes to the player with more money.
- **AC-08:** Reloading after the game shows the same results. After a server restart, the results still show.
- **AC-09:** Saving `server.ts` during a turn and during a break restarts the server. The game goes on where it was. A break that ended during the restart starts its turn as soon as the server is back.
- **AC-10:** A fourth player joins during a game. Their row says "Watching", they're never marked, and they can't bid. When Hosty starts the next game, they play.
- **AC-11:** Ana leaves during a game and comes back with the code. She has the same money, cards and points. While she was gone, she wasn't marked.
- **AC-12:** Hosty bans Bruno during a game. Bruno leaves the game and doesn't appear in the results. If that leaves fewer than 2 players who can play, the game ends.
- **AC-13:** Hosty starts a second game. Everyone has $800, no cards and 0 points again, and cards sold in the first game come up again.
- **AC-14:** **Start game**, **Next card** and the bid box work with the keyboard alone, with visible focus. At 360px wide nothing scrolls sideways, including the results.

## Out of scope

- **Results and history pages,** and a player's list of past games (milestone 8). This spec saves the results and shows the last game in the room.
- **The auction master** reading offers in the chat (milestone 5).
- **Ending or pausing a game early,** or undoing a sale.
- **Game settings:** the starting money, the 4-card limit, the break's length, the points, which cards are in a game, or the number of seats.
- **Watchers bidding,** or joining a game that's already running.
- **Restoring a banned player's cards** to the game.
