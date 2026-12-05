# Spec 003: One auction

| Author | Spec ID | Status | Branch | Last Updated |
| --- | --- | --- | --- | --- |
| Camilo C. Pacheco | 003 | Done | `feature/one-auction` | 2026-12-04 |

Changed by [clarification 01](clarification_01.md): an auction starts with no offer, and the marked player's forced bid only applies when the countdown runs out with nobody offering.

## Summary

The room master starts an auction. The server picks an item and marks a player. Everyone can offer the starting price and then raise with the bid box, and every accepted offer restarts a 10-second countdown that the server owns. When it ends, the highest offer wins. With no offer, the marked player buys at the starting price. Either way the money moves and the item changes hands exactly once. This is [milestone 3 of the roadmap](../../roadmap.md#3-one-auction). Its lessons are a clock the server owns, late offers, race conditions, live state in Redis, and `useOptimistic`.

## Rules

These follow [the intent's rules](../../intent.MD#rules) and its suggested defaults: the item's own starting price is the forced minimum, a marked player who can't pay is skipped, the marked player may raise again after being outbid, the smallest raise is $1, and everyone sees everyone's money.

### Starting an auction

- Only the **room master** can start an auction, with **Start auction**. One auction runs in a room at a time.
- Starting needs at least **2 players seated** in the room. Away players count, because they still hold a seat.
- The server picks the **item** at random among the items not yet sold in this room that at least one seated player can pay for.
- The server **marks** a seated player who can pay that item's starting price. The room master can be marked.
  - **The first auction** in the room marks a player at random.
  - **After that, the mark moves in seat order**, the order players took their seats, as in the member list. It wraps from the last seat to the first. If the first mark was player 4 of 6, the next auctions mark players 5, 6, 1, 2 and so on.
  - **A player who can't pay** the item's starting price, for example one with no money left, is skipped, as the intent says. The mark goes on to the next player.
  - If the last marked player has left the room, the mark goes to the next player seated after their place.
  - Online or away doesn't matter: an away player still holds a seat.
- **The auction starts with no offer.** The marked player is the one who buys at the starting price if the countdown runs out with nobody offering: the forced bid. That's why only a player who can pay is marked.
- If every item has been sold in this room, or no seated player can pay any remaining item, the auction can't start, and the room master sees why.

### Offers

An offer counts only if all of these hold. The server checks them in this order and answers with the first that fails:

| Check | Refused with |
| --- | --- |
| The amount is a positive whole number of dollars | `invalid` |
| The bidder holds a seat in a room | `no_seat` |
| An auction is running in that room | `no_auction` |
| It arrived before the countdown ended, by the server's clock, and before the closer claimed the auction | `ended` |
| The bidder doesn't already hold the highest offer | `highest` |
| Before the first offer, the amount is at least the starting price. After it, the amount is at least $1 more than the current offer | `too_low`, with the current offer (`null` before the first) and the minimum the server accepts now |
| The bidder has that much money | `too_much`, with their money |

- **Anyone seated can make the first offer**, the marked player included, at the starting price or more. `highest` can't happen before it, because nobody holds an offer.
- Every accepted offer becomes the current offer and **restarts the countdown at 10 seconds**.
- The marked player can raise again once someone else has outbid them.
- **Offers are binding.** An offer stands if the bidder leaves, loses their seat when their grace runs out, or is banned. If it's still the highest when the countdown ends, they buy the item.
- **Two offers at the same moment:** the server checks and applies offers one at a time per room. The first one processed is accepted, and the second must beat it or is refused with `too_low`. Two offers of the same amount can never both win.
- **The server's clock decides.** An offer is timed when it reaches the server. One that arrives at or after the end of the countdown is refused with `ended`, whatever the bidder's page showed.
- A player who takes a seat while an auction runs can bid at once.

### The countdown and the sale

- The countdown is **10 seconds** from the start, and again from every accepted offer.
- When it reaches zero, the **highest offer wins**. **With no offer, the marked player buys at the starting price**: the forced bid. It's binding like any offer, so it applies even if the marked player has left, lost their seat or been banned. In one database transaction, the buyer pays the price and the sale is recorded. The sale carries the auction's id, so closing the same auction twice records nothing the second time. That covers two sweeps, or a sweep and a restart, both trying to close it.
- Every auction ends in exactly one sale.
- An item sells **once per room**. It doesn't come up again in that room.
- **A restart during an auction** (in development, saving server code) doesn't lose it. The auction lives in Redis. When the server starts, it picks up running auctions. One whose countdown ended while the server was down closes at once with the highest offer it had.
- If the room closes while an auction runs (its last seat frees), the auction ends without a sale.

```mermaid
flowchart TD
  A[Room master presses Start auction] --> B[Server picks an item and marks a player]
  B --> D[Countdown: 10 seconds, no offer yet]
  D -->|The first offer, at the starting price or more, or a raise of $1 or more| E[It becomes the current offer]
  E --> D
  D -->|Reaches zero with an offer| F[Highest offer wins: money moves, the item changes hands]
  D -->|Reaches zero with no offer| H[The marked player buys at the starting price]
  H --> G
  F --> G[Everyone sees Sold to Ana for $150]
```

### Money and items

- A player gets **$500** the first time they take a seat in a room. Money and items belong to the player **in that room**. They keep them if they leave and come back, until the room closes. Milestone 4 will give each game its own money.
- Money only changes when a sale closes. It isn't held while an offer stands. A player holds at most one seat, and a room runs one auction at a time, so an offer can't be spent twice.
- Everyone sees every seated player's money and how many items they've bought.
- **Money runs out before items.** The 34 starting prices add up to $3,180, and a full room of 6 holds $3,000. So a room ends with "Nobody can pay for an item" long before "No items left". Milestone 4 decides the balance.

### With the room master tools (spec 002)

- **A muted player can still bid** with the bid box, as spec 002 promised. `/bid` is an offer, not a chat message, so mute doesn't block it.
- **A banned player's offer stands**, as when leaving. What a ban does to a game in progress is decided in milestone 4.
- The auction goes on when the room master changes or leaves.

## Data layer

New tables in PostgreSQL, owned by the DB expert. Amounts are whole dollars.

| Table | Columns | Why |
| --- | --- | --- |
| `items` | `id` (the card's id in sharp-tcg, such as `sokrig_warrior`), `name`, `family` (`Sokrig`, `Konigia` or `New Avalon`), `starting_price` (more than 0) | What goes up for auction. The card's id is already unique and stable. In milestone 4, owning several items of the same family earns bonus points, and the points go into this table. |
| `room_wallets` | `room_id` → `rooms`, `user_id` → `users`, `money` (0 or more). Primary key (`room_id`, `user_id`) | A player's money in a room. The row is created with $500 when they first take a seat there, in the same transaction as the seat. The CHECK on `money` stops a bug from making it negative. |
| `sales` | `id` (the auction's id), `room_id` → `rooms`, `item_id` → `items`, `buyer_id` → `users`, `marked_id` → `users`, `price`, `sold_at` (with time zone). Unique (`room_id`, `item_id`) | One row per closed auction. Using the auction's id as the primary key makes closing twice a no-op. The unique pair stops an item selling twice in one room, and its `room_id` prefix serves "who owns what in this room". |

- **The items** are the 34 cards of the Sokrig, Konigia and New Avalon families from the sharp-tcg project (`data/cards/`):
  - **Picture:** each item's picture is its card's Full Presentation, drawn by sharp-tcg's own `CardView` in Godot and saved as `public/items/<id>.webp`. The app finds a picture by the item's id, so the table needs no column for it.
  - **Starting price:** it comes from the card's rarity: C $40, B $70, A $100, S $140.
  - **Seeding:** a migration inserts the rows, so the development and test databases get the same items.
- **The running auction lives in Redis**, like the grace deadlines: one key per room, holding the auction's id, item, marked player, current offer and bidder, and when the countdown ends. It's short-lived and changes on every offer, and Redis keeps it through a dev server restart.
- **Who owns what** comes from `sales`. A player's items in a room are the sales where they're the buyer.
- **Where the mark goes next** comes from the room's last sale, which records who was marked, and the seat order in `room_members`. No extra state is needed.

## Technologies and real-time events

- **Socket events with acknowledgements**, like the spec 002 tools. Players act from the live room page, which already holds the socket, and an offer needs an answer in milliseconds.
- **Offers are checked and applied in one Lua script** in Redis: compare with the current offer, check the countdown hasn't ended and the bidder isn't the highest, then write the new offer and the new end time. Redis runs a script without interleaving, so two offers at the same moment apply one after the other. The bidder's money comes from PostgreSQL before the script. It can't change during the auction, because money only moves when a sale closes.
  - The server reads which auction is running before it reads the money, and the script refuses with `ended` if the auction has changed since. An offer sent as one auction closes can't land on the next one with the money from before that sale.
- **The server closes auctions with a sweep every 250 ms**, not a timer per auction. It finds overdue auctions in a Redis sorted set scored by end time, the same way the grace sweep finds expired seats.
  - **Claiming:** a Lua script checks the end time and marks the auction closing in the same step. An offer refuses a closing auction with `ended`, even if it arrives just before the end time.
  - **Why a sweep:** there's no timer to set again on every offer.
  - **After a restart:** the first pass closes whatever ended while the server was down.
  - **The cost:** the 250 ms only delays the "Sold" message. Late offers are refused by the end time, not by the sweep.
  - Running one server process is already a decision in the intent.
- **The sale** is one PostgreSQL transaction: lock the room's row, insert the sale, then take the price from the buyer's wallet. The auction leaves Redis only after that commits. If the server stops in between, the restart closes the auction again, and the sale's primary key turns the repeat into a no-op.
  - The lock orders the sale against the last player leaving. If the room has closed first, nothing is sold.
- **The countdown on the pages:** the server sends when the countdown ends and its own current time. Each page measures its clock's offset from that, so a page with a wrong clock still shows the right seconds. The server never trusts the page's time.
- **`useOptimistic`** shows your own offer at once as pending, and rolls it back with the server's reason if refused.

New and changed events (in `src/lib/events.ts`):

| Event | Direction | Payload | Reply |
| --- | --- | --- | --- |
| `auction:start` | client → server | none | `ok`, or an error: `not_master`, `running`, `too_few_players`, `no_items`, `nobody_can_pay` |
| `auction:bid` | client → server | `{ amount }` | `ok`, or an error from [the offers table](#offers) |
| `auction:state` | server → room | The running auction (id, item name and starting price, marked player, current offer and bidder, both `null` before the first offer, when the countdown ends, the server's time), or the last sale in the room | |
| `room:members` | server → room | Each member gains `money` and `items` (how many they've bought) | |
| `room:enter` | client → server | unchanged | The snapshot gains `auction`, the same shape as `auction:state` |

- Every accepted offer, start and sale broadcasts `auction:state` to the whole room. A sale also broadcasts `room:members`, because money and items changed.
- A refused offer or start changes nothing and tells only the sender.

## UI behavior

### The auction panel

A panel on the room page, above the chat, for every seated player:

- **No auction running:** the last sale in the room, if there was one ("Sold: Old Clock to Ana for $150"). The room master sees **Start auction**.
  - While fewer than 2 players are seated, it's disabled with "Needs 2 players" next to it.
  - If the server refuses a start, the reason shows next to the button: "No items left" or "Nobody can pay for an item". The page can't know these in advance.
- **Auction running:**
  - the item's card picture, with its name, family and starting price as text;
  - "Ana is marked: if nobody offers, Ana buys at $100", for as long as the auction runs;
  - the current offer and who made it, or "No offers yet";
  - the countdown in seconds. The last 3 seconds look urgent, with text as well as color.
- **The bid box:**
  - a **Bid $151** button for the smallest raise. Before the first offer it shows the starting price, **Bid $100**, for every player, the marked one included;
  - an amount field with its own **Bid** button for any amount;
  - while you hold the highest offer, they're replaced by "You have the highest offer";
  - when you can't afford the smallest raise, they're replaced by "You can't raise: you have $120".
- **Your offer** shows at once as pending. If the server refuses it, it disappears and the reason shows under the bid box, for example "Bruno offered more: the offer is now $160. Offer at least $161.", or "Too late: the auction has ended". The name comes from the page's latest state. If that's older than the refusal, the text says "Someone offered more".
- **No answer in 5 seconds:** a start or an offer that gets no answer shows "Couldn't start the auction. Try again." or "Couldn't send your offer. Try again.". Sending again is safe: a second start gets `running`, and if the first offer did land, the repeat is refused with `highest`.
- **Screen readers** hear the start, accepted offers and the sale in a polite live region: "Tiger Queen is up at $100. Ana is marked", "Bruno offers $160", "Tiger Queen sold to Bruno for $160". The item's name keeps two sales from reading the same, because a screen reader skips a line that repeats. The countdown isn't announced every second.
- **The card picture** is served as it is, without Next's image optimizer: the files are already sized for the panel, and the optimizer left the card blank for a few seconds the first time it was shown.

### `/bid` in the chat

- A chat message of the form `/bid 150` is sent as an offer, never as a chat message. Nobody sees it in the chat.
- The answer shows under the chat box, the way chat errors do.
- `/bid` without a valid amount shows "Write /bid and an amount, like /bid 150" and sends nothing.

### Members

- Each row shows the player's money ("$350") and their items ("2 items"), as text.

### Keyboard and small screens

- **Start auction**, both Bid buttons and the amount field work with the keyboard alone, with visible focus.
- Enter in the amount field sends the offer.
- At 360px nothing scrolls sideways, and the bid box stays reachable with the chat box.

## Security

- **The server decides every offer** from its own state and clock: the seat, the current offer, the bidder's money and the time it arrived. The page only shows what the server says.
- Every payload is checked with Zod: `amount` is a positive whole number.
- `auction:start` checks from the database, with the room's row locked, that the caller is the room's current master. This is the same lock and check as the spec 002 tools.
- The sale is guarded twice in the database: the primary key on the auction's id and the unique (`room_id`, `item_id`). The CHECK on `room_wallets.money` stops a negative balance.
- A refused event changes nothing and tells nobody but the sender.

## Acceptance criteria

Use three players, each in their own browser or private window: Hosty (the room master), Ana and Bruno.

- **AC-01:** Only Hosty sees **Start auction**. While Hosty is alone in the room, it's disabled and says "Needs 2 players".
- **AC-02:** With Ana and Bruno seated, Hosty starts an auction. Within a second all three see:
  - the item's card picture, name, family and starting price;
  - who is marked, and "No offers yet";
  - a countdown from 10.
- **AC-03:** A player who isn't the highest bidder presses **Bid $X**. Their offer shows on their page at once, then for everyone, and the countdown goes back to 10.
- **AC-04:** Bruno types `/bid` with an amount above the current offer in the chat box. It's accepted as an offer, and no chat message appears for anyone. `/bid hello` shows how to write it and sends nothing.
- **AC-05:** These are refused with their reason, and nothing changes for anyone:
  - before the first offer, an amount below the starting price;
  - an amount not above the current offer;
  - an amount above your money;
  - a raise while you hold the highest offer.
  For the last one, the bid box hides its buttons. Check the server too, from the browser console of a player who doesn't hold the highest offer:

  ```js
  const { io } = await import("/socket.io/socket.io.esm.min.js");
  const s = io();
  s.emit("room:enter", { code: "<room code>" }, () => {
    s.emit("auction:bid", { amount: 1 }, console.log); // { ok: false, error: "too_low", ... }
  });
  ```
- **AC-06:** When the countdown reaches zero, everyone sees "Sold to … for $…". With no offer, the buyer is the marked player at the starting price. With offers, it's the highest bidder. On every page, the buyer's money drops by the price and their item count goes up by one.
- **AC-07:** Ana and Bruno bid against each other in the last second of the countdown, several times. Each auction ends in exactly one sale. Across all players, the money in the room is down by exactly the sum of the sale prices.
- **AC-08:** Hosty mutes Ana. Ana can still bid with the bid box.
- **AC-09:**
  - Reloading during an auction shows the same item, offer and countdown.
  - Leaving and joining again with the code keeps your money and items.
  - A player who leaves while holding the highest offer still buys the item when the countdown ends.
- **AC-10:** Saving `server.ts` during an auction restarts the server. The pages reconnect, and the auction ends with exactly one sale. If the countdown ran out during the restart, the auction closes as soon as the server is back.
- **AC-11:** After a countdown ends, an offer sent from the console (as in AC-05, with a high enough amount) is refused with `ended` or `no_auction`, and nothing changes.
- **AC-12:** An item sold in the room doesn't come up again. When every item has been sold, pressing **Start auction** shows "No items left".
- **AC-13:** Start auction, the bid buttons and the amount field work with the keyboard alone, with visible focus. At 360px wide nothing scrolls sideways, and the bid box and chat box are both reachable.
- **AC-14:** Hosty, Ana and Bruno are seated in that order. Hosty runs four auctions in a row. The first marks anyone. After that, the mark moves in seat order and wraps around: if the first was Ana, the next ones mark Bruno, Hosty and Ana. A player who can't pay the next item's starting price is skipped, and the mark goes to the player after them.
- **AC-15:** Right after the start, a player who isn't marked presses **Bid $X**, the starting price. It becomes the current offer, and the countdown restarts at 10. If nobody raises, that player buys the item at the starting price, and the marked player pays nothing.

## Out of scope

- **The game around the auction** (milestone 4): turns that start by themselves, points, the bonus for several items of one family, collections, the end of the game and its winner, and joining a game already running.
- **What a ban does to a game** beyond the offer standing (milestone 4).
- **Reading offers from natural language** in the chat ("make it 200"), and the auction master's lines (milestone 5). `/bid 150` is a command, not language.
- **Cancelling an accepted offer** (the intent's undo for a misread offer, milestone 5), and a pause or cancel button for the room master.
- **Spoken offers** and the on-time rule for them (milestone 7).
- **A list of who bought what and for how much,** and past games (milestone 8). Members show only how many items they own.
- **More than one auction at a time** in a room, holding money while an offer stands, and buying on credit.
