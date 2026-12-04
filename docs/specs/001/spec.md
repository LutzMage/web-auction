# Spec 001: Lobby

| Author | Spec ID | Status | Branch | Last Updated |
| --- | --- | --- | --- | --- |
| Camilo C. Pacheco | 001 | Done | `feature/001-lobby` | 2026-12-03 |

## Summary

Players create a room, share its 6-character code, and friends join by typing it. Everyone in the room sees who's there and who's online, and talks in a text chat. A dropped connection or a reload doesn't cost a player their seat. This is [milestone 1 of the roadmap](../../roadmap.md#1-lobby): the rooms, presence and chat that every later milestone builds on.

## Rules

### Rooms and codes

- Only signed-in players (guest sign-in) can create or join a room.
- Creating a room gives it a code of 6 characters from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`. The characters 0, O, 1, I and L are left out because they're easy to confuse when read aloud or copied from a screen. That leaves 31 characters and about 887 million codes, so a collision is rare, and guessing a code is impractical.
- Codes are generated with `crypto.randomInt`, not `Math.random`, so they can't be predicted.
- A code is unique among open rooms. If a new code matches an open room, the server draws another one. A closed room's code may be reused later.
- Typing a code is forgiving: lowercase letters are accepted, and spaces and dashes are ignored.
- The player who creates a room is its room master and takes its first seat. In this spec the room master only gets a badge. The tools come in spec 002.

### Seats

- A room has 6 seats, the comfortable limit for the camera and microphone mesh in milestone 6.
- A player holds at most one seat at a time. While they hold one, they can't create or join another room until they leave. This keeps "where am I playing?" simple for the game milestones.
- Joining takes a free seat. When all 6 are taken, the room is full.
- Two players racing for the last seat can't both get it: the server locks the room's row while it counts the seats.
- Opening a room's URL works as an invitation: a signed-in player without a seat sees a button to join it.

### Presence and the 2-minute grace

- A player is **online** while at least one of their tabs is connected to the room, and **away** when none is. Only the room page connects to the room: a player who goes back to the home page is away, and loses the seat after 2 minutes unless they return.
- When the last connection drops (a reload, a closed tab, a lost network), the seat is held for 2 minutes. A reload or a closed tab shows up right away. A lost network shows up after up to 45 seconds, when Socket.IO's heartbeat gives up. Coming back within that time restores it, along with the player's place in the member list. After 2 minutes the seat frees up and the player leaves the room.
- A new seat starts with the same 2-minute grace, so a player who joins and never connects doesn't hold it forever.
- Pressing **Leave** frees the seat right away.
- When a room's last seat frees up, the room closes: its code stops working, and its page says the room has closed. Its rows stay in the database.

### Chat

- Any player with a seat can send messages, whether they're online or reconnecting.
- A message is 1 to 500 characters after trimming spaces. It's shown as plain text: no HTML, Markdown or link previews.
  - Characters are counted the way JavaScript counts them, so some emoji count as 2. This is never looser than the database's limit.
  - A message can't contain a null character, because PostgreSQL text can't store one.
- The server stamps each message with its time and order. Every player sees the messages in the same order, the server's.
- Messages are stored. Entering the room, after joining or reconnecting, shows the last 50.

## Data layer

Three new tables in PostgreSQL, owned by the DB expert:

| Table | Columns | Why |
| --- | --- | --- |
| `rooms` | `id` (uuid), `code`, `master_id` → `users`, `created_at`, `closed_at` (null while open) | The room and its code. `closed_at` instead of deleting keeps the history for milestone 8. |
| `room_members` | `room_id` → `rooms`, `user_id` → `users`, `joined_at`, `left_at` (null while seated) | Seats. A row per stay, so milestone 2 can find "who has been here longest" with `joined_at`. |
| `messages` | `id` (bigint identity), `room_id` → `rooms`, `user_id` → `users`, `body`, `created_at` (with time zone) | Chat. The identity column gives every message a total order, so ties in `created_at` don't matter. The older tables' timestamps have no time zone. |

Constraints and indexes that carry the rules:

- **Unique code among open rooms:** a partial unique index on `rooms.code` where `closed_at` is null.
- **Code format:** a CHECK constraint on `rooms.code`: 6 characters from the alphabet.
- **One seat per player:** a partial unique index on `room_members.user_id` where `left_at` is null.
- **Counting seats:** an index on `room_members (room_id, joined_at)` where `left_at` is null. It also gives the seat order.
- **Message length:** a CHECK constraint on `messages.body` (1 to 500 characters), so bad data can't get in even through a bug.
- **Loading the last 50 messages:** an index on `messages (room_id, id)`.

Live state lives in Redis, because the development server restarts on every save, and a timer held only in memory would be lost:

- **Grace deadlines:** a sorted set of `roomId:userId` scored by the time the seat expires. Connecting removes the entry. Every few seconds the server frees the seats whose deadline has passed.
- **Rate limits** (see [Security](#security)):
  - Failed joins: a counter per player that expires a minute after the first failure.
  - Chat: a sorted set of each player's sends in the last 10 seconds, so the limit holds in any 10-second span, not just in fixed blocks.

When the server starts, it gives every open seat a fresh grace deadline, unless one already exists. That way a seat whose player disappeared while the server was down still frees up, and players who reconnect within seconds keep theirs.

## Technologies and real-time events

- **Server Actions** create a room, join one by code and leave one. These steps change seats in PostgreSQL inside a transaction, and then redirect.
- **Socket.IO** carries presence and chat. Each room is a Socket.IO room (`room:<id>`), so a broadcast reaches only its players.
- Every seat change broadcasts the new member list, whichever path made it: a Server Action, a socket event or the grace sweep. Next.js bundles Server Actions apart from `server.ts`, so a plain module import would give them a second, empty Socket.IO instance. Instead, `server.ts` shares its instance through `globalThis`.
- **The event contract** (names, payloads and Zod schemas) lives in `src/lib/`, so the server and the pages use the same types:

| Event | Direction | Payload | Reply |
| --- | --- | --- | --- |
| `room:enter` | client → server | `{ code }` | Acknowledged with a snapshot: room, members, last 50 messages. Or an error: `not_found`, `closed`, `no_seat`. |
| `chat:send` | client → server | `{ body }` | Acknowledged with the stored message. Or an error: `invalid`, `rate_limited`, `no_seat`. |
| `room:members` | server → room | the full member list (name, online or away, room master) | |
| `chat:message` | server → room, except the sending tab | one stored message | |

- The sending tab gets its message in the `chat:send` reply instead of `chat:message`, so its pending copy never shows twice. The player's other tabs get `chat:message`. Pages order messages by `id`, the server's order, not by arrival.
- **Reconnecting** sends `room:enter` again and replaces the page's state with the fresh snapshot. A room holds at most 6 players and 50 messages, so a full snapshot is cheap. It's also simpler and safer than replaying the events that were missed. The page keeps its own unconfirmed messages through the replacement.
- **Tests:** Vitest for unit and integration tests, and Playwright for the end-to-end flows. They're installed in the plan's phase 0.

## UI behavior

### Home (`/`)

- **Signed out:** the existing guest sign-in.
- **Signed in without a seat:** a **Create a room** button and a **Join with a code** form. The code field has a visible label, uppercases what you type, takes up to 6 characters and turns off autocomplete. Errors appear under the field and are announced to screen readers: no open room with that code, the room is full.
- **Signed in with a seat:** "You're in room K7QX3M", with **Go back** and **Leave** buttons instead of create and join.

### Room (`/rooms/[code]`)

- **Header:** the room code, a button that copies it, and **Leave**.
- **Members:** up to 6 names. Each shows "online" or "away" as text, with a matching dot, so color isn't the only signal. The room master has a badge.
- **Chat:** newest messages at the bottom, each with the sender's name and the time (HH:MM, local time).
  - Your own messages look different from others'.
  - The chat follows new messages unless you've scrolled up to read.
  - The message list is a `role="log"` region, so screen readers announce new messages politely.
- **Sending:** a message appears right away as pending, and becomes normal when the server confirms it. If it fails, it shows "Not sent" with a retry button and the reason: too long, or too many messages.
  - A message over 500 characters is refused in the page before it's sent. The text stays in the box.
  - Messages written while reconnecting say "Waiting to reconnect…" and go out, in order, once the snapshot arrives.
  - A message already sent when the connection drops shows "Not sent", because the page can't tell whether it arrived. The fresh snapshot shows whether it did.
  - The message box stays stuck to the bottom of the screen, so the page keeps a focused control (such as Retry) scrolled clear of it. After Retry, focus returns to the message box.
- **Reconnecting:** while the socket is disconnected, a banner says "Reconnecting…". It disappears when the snapshot arrives.
- **Without a seat:** the page shows a **Join this room** button. Signed-out visitors are asked to sign in first.
- **Closed or unknown room:** the page says "This room doesn't exist or has closed", with a link home.
- **Small screens:** the member list sits above the chat, the message box stays at the bottom of the screen, and nothing scrolls sideways at 360px wide.

## Security

- Every socket connection carries the player's session, which already works. Every event payload is checked with Zod.
- The server never trusts the page about seats. `room:enter` and `chat:send` work only for a player who holds a seat in that room.
- **Chat rate limit:** at most 10 messages per 10 seconds per player, in any 10-second span and across all their tabs. Extra messages are rejected with `rate_limited`. Rejected messages don't count, so a retry works as soon as the oldest message leaves the window.
- **Join attempts:** at most 10 failed codes per minute per player, so nobody can try codes in bulk.
- Chat text is rendered as text. React escapes it, and nothing renders it as HTML.

## Acceptance criteria

- **AC-01:** A signed-in player presses **Create a room**. They land on the room page and see a 6-character code made only of allowed characters. They're the only member, marked as room master.
- **AC-02:** A second player in a private window types the code in lowercase with a space in it, and joins. Within a second, both see each other in the member list as online.
- **AC-03:** Typing a code that matches no open room shows "No open room with that code" under the field, and the player stays on the home page.
- **AC-04:** With 6 players in a room, a seventh who types the code sees "This room is full".
- **AC-05:** A message sent by one player appears for every member, in the same order for all. An empty message can't be sent. A message over 500 characters is refused.
- **AC-06:** After 55 messages, reloading the room page shows the same seat, the member list, and the last 50 messages. While the page reloads, the others see the player as away, then online again.
- **AC-07:** A player closes their tab. The others see them as away within a few seconds. A player who comes back within 2 minutes has their seat again. One who doesn't is gone from the member list after 2 minutes.
- **AC-08:** A player presses **Leave**. They're back on the home page, and the others see them leave right away.
- **AC-09:** When the last player leaves, or their 2 minutes run out, the room closes. Its code no longer joins, and its page says it has closed.
- **AC-10:** A player with a seat sees "You're in room …" on the home page, and can't create or join another room until they leave.
- **AC-11:** A signed-in player without a seat opens a room's URL and sees **Join this room**. Pressing it seats them.
- **AC-12:** Saving `server.ts` restarts the server. Open room pages show "Reconnecting…", then recover their members and chat without a reload, and nobody loses their seat.
- **AC-13:** Sending more than 10 messages within 10 seconds shows that you're sending too fast, and the extra messages don't reach anyone.
- **AC-14:** The whole flow (create, join, chat, leave) works with the keyboard alone, with visible focus. Online and away are readable without seeing color.
- **AC-15:** At 360px wide, the home and room pages don't scroll sideways, and the message box stays reachable.

## Out of scope

- **Room master tools** (mute, ban, handing over the role, what happens when the room master leaves): spec 002. Until then, a room whose room master leaves goes on without one.
- The game itself: items, offers, money and turns.
- Camera and microphone.
- A public list of rooms. Rooms are joined by code or by link only.
- Holding seats in several rooms at once, and watching a room without a seat.
- Changing your nickname, and avatars.
- Join and leave notices in the chat, typing indicators, read receipts, editing or deleting messages, and formatting, links or emoji pickers in messages.
- Cleaning up old rooms and messages. Their rows stay in the database.
