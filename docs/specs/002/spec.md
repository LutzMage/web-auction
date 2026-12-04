# Spec 002: Room master tools

| Author | Spec ID | Status | Branch | Last Updated |
| --- | --- | --- | --- | --- |
| Camilo C. Pacheco | 002 | Done | `feature/002-room-master-tools` | 2026-12-04 |

## Summary

The room master keeps the room in order: they can mute a player for 5 minutes, ban a player and unban them later, and hand the role to someone else. When the room master's seat frees, the player who has been in the room longest takes over, so an open room always has one. This is [milestone 2 of the roadmap](../../roadmap.md#2-room-master-tools). Its lesson is authorization on the server: every handler checks who is asking, whatever the page shows.

## Rules

### Who can do what

| Action | Who | On whom |
| --- | --- | --- |
| Mute, unmute | The room master | Any other player with a seat in the room, online or away |
| Ban | The room master | Any other player with a seat in the room, online or away |
| Unban | The room master | Any player banned from the room |
| Hand over the role | The room master | Any other player with a seat in the room, online or away |

- The room master can't act on themselves.
- The tools only work in the room where the player is room master.
- The page shows the tools only to the room master, but that's for convenience. The server decides every action from the database, whatever the page shows or sends.

### Mute

- A mute lasts **5 minutes**. Then it ends on its own, without anyone doing anything.
- The room master can unmute early. Muting a muted player starts a fresh 5 minutes.
- While muted, the player's new chat messages are refused by the server and reach nobody. The messages they sent before the mute stay in the chat.
- A muted player keeps their seat and everything else. They still show as online or away, and in milestone 3 they can still make offers with the bid box. Milestone 6 extends mute to their microphone.
- Leaving and rejoining the room doesn't end a mute. The 5 minutes keep running.
- A room master can't be muted. A muted player who becomes room master is unmuted at that moment.

### Ban

- Banning a player frees their seat right away, as if they had pressed Leave, and their open tabs leave the room.
- A banned player can't take a seat in that room again, by code or by link, until the room master unbans them or the room closes. Trying the code while banned counts toward the 10 failed join attempts per minute, as a full room does.
- Unbanning doesn't give the seat back. It only lets the player join again with the code, if a seat is free.
- Messages a banned player already sent stay in the chat.
- **Known limit:** guests have no real account, so a banned guest can sign out and come back as a new guest. Bans that stick need a real sign-in, which the roadmap lists under Later.

### Room master role

- **Handing over:** the room master picks another player with a seat. After confirming, the role moves at once and the old room master becomes a regular player.
- **When the room master's seat frees** (they press Leave, or their 2-minute grace runs out), the role passes to the seated player who has been in the room longest: the earliest `joined_at` of the current stay. It happens in the same transaction that frees the seat, so there's never a moment without a room master while players remain. If nobody remains, the room closes, as in spec 001.
- **While the room master is away** (disconnected, within the 2-minute grace), they keep the role. Coming back in time changes nothing. Passing the role on during a short reload would be confusing, and the grace already decides when a player has really gone.

```mermaid
flowchart TD
  A[Room master's seat frees] --> B{Anyone still seated?}
  B -- no --> C[Room closes]
  B -- yes --> D[Longest-seated player becomes room master]
  D --> E[Their mute ends, if any]
  E --> F[Everyone gets the new member list]
```

## Data layer

One new table in PostgreSQL, owned by the DB expert:

| Table | Columns | Why |
| --- | --- | --- |
| `room_bans` | `room_id` → `rooms`, `user_id` → `users`, `banned_by` → `users`, `created_at` (with time zone). Primary key (`room_id`, `user_id`) | One row per banned player per room. The primary key makes banning twice a no-op and serves "is this player banned here?" during a join. Unbanning deletes the row: nothing in the roadmap needs a ban history. |

- **The room master** stays in `rooms.master_id`, which spec 001 already has. Handing over and the automatic handover update it.
- **Longest-seated player:** the existing index on `room_members (room_id, joined_at)` where `left_at` is null already gives seats in join order.
- **Mutes live in Redis,** like the grace deadlines: they're short-lived, and an expiring key ends them by itself. The key is `mute:<roomId>:<userId>`, its value is the end time, and it expires at that time. Reading the 6 members' mutes is one `MGET`. A restart doesn't lose them, because Redis keeps running when the dev server restarts.

## Technologies and real-time events

- **Socket events with acknowledgements** carry the tools, not Server Actions. The room master acts from the live room page, which already holds the socket. The acknowledgement gives an immediate answer, and every room event stays in one place. The rules live in plain functions in `src/server/moderation.ts` that take the database and Redis clients, like `rooms.ts` and `chat.ts`, so tests call them directly.
- **Every handler** reads the caller's seat and the room's `master_id` inside a transaction that locks the room's row (`FOR UPDATE`), the same lock that joining and leaving take. Two actions at the same moment run one after the other. A room master who has just handed over the role can't ban anyone a millisecond later. A join can't slip in past a ban that is being written.
- **Joining** checks `room_bans` inside the transaction that takes the seat, and refuses with a new error, `banned`.
- **Sending a chat message** checks the mute before the rate limit, so refused messages don't use up the player's 10 per 10 seconds.

New and changed events (in `src/lib/events.ts`):

| Event | Direction | Payload | Reply |
| --- | --- | --- | --- |
| `room:mute` | client → server | `{ userId }` | `ok`, or an error: `not_master`, `no_target`, `invalid` |
| `room:unmute` | client → server | `{ userId }` | the same |
| `room:ban` | client → server | `{ userId }` | the same |
| `room:unban` | client → server | `{ userId }` | the same |
| `room:transfer` | client → server | `{ userId }` | the same |
| `room:members` | server → room | `{ members, bans }`. Each member gains `mutedUntil` (an ISO time, or null). `bans` lists banned players' ids and names | |
| `chat:send` | client → server | unchanged | Gains the error `muted`, with the time the mute ends |

- `no_target` means the player acted on doesn't hold a seat in the room (or, for unban, isn't banned). A second ban of the same player gets `no_target`, because the first one freed their seat. `invalid` covers a bad payload and acting on yourself.
- Unmuting a player who isn't muted succeeds and changes nothing.
- A banned player's tabs get `no_seat` from `room:enter`. The room page learns about the ban when the server renders it.
- Every action that changes the room broadcasts the new `room:members`, so all pages update at once. The `room:enter` snapshot carries the same `members` and `bans`.
- A mute ends without an event: each page knows `mutedUntil` and updates itself at that time. The server checks the time on every message, so a page whose clock is a little off can only show the wrong state for a moment. It can't send a message early.
- Banned players' names reach every page with the member list, but only the room master's page shows them. Everyone in the room saw those names already.

## UI behavior

### Room master

- Each other player's row in the member list has a **Manage** button, which opens a menu: **Mute for 5 minutes** (or **Unmute**), **Make room master**, and **Ban**.
- **Ban** and **Make room master** ask for confirmation in a dialog that names the player and says what happens:
  - "Ban Ana? Ana loses their seat and can't join again until you unban them." The page can't know a guest's pronouns, so it repeats the name.
  - "Make Ana room master? You'll lose the room master tools."
- **Mute** acts at once, because it ends by itself and can be undone.
- A **Banned** section under the member list shows each banned player with an **Unban** button. It's hidden when nobody is banned.
- If an action is refused, the dialog says why. Mute, Unmute and Unban have no dialog, so their reason appears in the member list's status line, which screen readers announce. For example, "You're no longer the room master", "Ana has already left" or "Ana is no longer banned".

### Everyone

- A muted player's row shows a **Muted until 21:45** tag (local time, HH:MM) as text, so it doesn't rely on color.
- The room master badge moves to the new room master as soon as the role changes.

### The player affected

- **Muted:** the message box is replaced by "You're muted until 21:45". When the mute ends, the box comes back without a reload. A message that was already on its way shows "Not sent" with the reason "You're muted".
- **Banned:** their room page switches to "You were banned from this room", with a link home. Joining by code shows "You can't join this room" under the field. Opening the room's link shows the same message instead of **Join this room**.
- **New room master:** a notice, "You're now the room master", in a polite live region, and the tools appear.

### Keyboard and small screens

- The Manage menu, the dialogs and the Unban buttons work with the keyboard alone, with visible focus.
- The dialogs keep focus inside while open. Escape closes them, and focus goes back to the button that opened them.
- At 360px nothing scrolls sideways, and the menu and dialogs fit the screen.

## Security

- **The server never trusts the page about roles.** Every tool event checks, from the database, that the caller is the room's current master and that the target is seated in the same room (or banned from it, for unban).
- Every payload is checked with Zod: `userId` must be a UUID.
- Mute and ban are enforced where the action happens, not on the page:
  - `chat:send` refuses muted players;
  - joining refuses banned players, in the same transaction that would seat them.
- A refused moderation event changes nothing and tells nobody but the caller.

## Acceptance criteria

Use three players: the room master (Hosty) and two others (Ana and Bruno), each in their own browser or private window.

- **AC-01:** Only Hosty sees the Manage buttons and the Banned section. Ana and Bruno see neither.
- **AC-02:** Hosty mutes Ana. Everyone sees "Muted until …" on Ana's row, about 5 minutes ahead. Ana's message box says she's muted. Messages she sent before stay in the chat. A message she tries to send, for example one already typed in another tab, reaches nobody.
- **AC-03:** 5 minutes after the mute, without a reload, Ana's tag disappears and she can chat again. In a second try, Hosty unmutes Ana before the 5 minutes, and she can chat at once.
- **AC-04:** Hosty mutes Ana. Ana leaves the room and joins again with the code within the 5 minutes. She's still muted until the same time.
- **AC-05:** Hosty bans Bruno and confirms. Bruno's page says he was banned. The others see him leave the member list at once. Joining with the code shows "You can't join this room", and the room's link shows the same instead of Join this room.
- **AC-06:** Hosty sees Bruno in the Banned section and unbans him. Bruno joins again with the code, and gets a seat if one is free.
- **AC-07:** Hosty makes Ana room master and confirms. The badge moves to Ana for everyone. Ana sees "You're now the room master" and the tools. Hosty's tools disappear.
- **AC-08:** The room master presses Leave. The player who has been in the room longest becomes room master at once.
- **AC-09:** The room master closes their tab:
  - If they come back within 2 minutes, they're still room master.
  - If they don't, after 2 minutes the longest-seated player becomes room master.
- **AC-10:** Ana, who isn't room master, sends a ban by hand from her browser console. She uses the Socket.IO client the server already serves, and her session cookie comes along. The reply is `not_master`, and nothing changes for anyone:

  ```js
  const { io } = await import("/socket.io/socket.io.esm.min.js");
  const s = io();
  s.emit("room:enter", { code: "<room code>" }, ({ snapshot }) => {
    const bruno = snapshot.members.find((m) => m.name === "Bruno");
    s.emit("room:ban", { userId: bruno.userId }, console.log);
  });
  ```
- **AC-11:** A muted player who becomes room master (Hosty hands the role to muted Ana) is unmuted, and can chat at once.
- **AC-12:** The Manage menu, both dialogs and Unban work with the keyboard alone, with visible focus. Escape closes a dialog and returns focus to its button. At 360px wide nothing scrolls sideways, and the menu and dialogs fit.

## Out of scope

- **Removing a player without a ban** (a kick that lets them rejoin).
- **Other mute lengths, reasons for a mute or ban, and a moderation log or history.** Unbanning deletes the ban.
- **Lines in the chat** announcing mutes, bans or a new room master. The member list and the affected player's own notice carry them.
- **Muting the microphone** (milestone 6). **Muting offers:** muted players can still use the bid box (milestone 3).
- **Bans that survive a new guest account,** and bans by IP address. They need real sign-in (roadmap, Later).
- **What a ban does to a game in progress** (milestone 4).
- **Deleting or hiding single messages, and more than one moderator per room.**
