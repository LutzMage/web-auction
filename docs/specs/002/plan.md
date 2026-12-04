# Plan 002: Room master tools

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/002-room-master-tools` |

## Context

Spec 002 gives the room master three tools and keeps the role filled:
- hand the role over, or pass it on automatically when the room master's seat frees;
- mute a player for 5 minutes;
- ban a player, with a list to unban them.

Today the room master is only a badge: `rooms.master_id` is set when the room is created and never changes. A room whose room master leaves goes on without one.

The work grows in three steps that each run on their own. The role comes first, because it needs no new data. Mute comes next and lives in Redis. Ban comes last, the only step with a new table. Each step adds server events, their tests and the page controls, so the backend developer and the frontend developer work in parallel. The database expert joins only for the ban table. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Where the rules live | `src/server/moderation.ts`: plain functions for mute, unmute, ban, unban and hand over. They all go through one shared check, `asMaster`, which locks the room and checks the caller, then the target. Mute keys live in `src/server/mute.ts`, like `grace.ts`. The automatic handover goes inside `leaveRoom` in `src/server/rooms.ts` | Tests call them directly, like `rooms.ts` and `chat.ts`. The handover must happen in the same transaction that frees the seat, and `leaveRoom` owns that transaction. Leave, the grace sweep and ban all free seats through it. |
| Socket handlers | In `registerRoomHandlers` (`src/server/presence.ts`), next to `chat:send`. One small helper parses `{ userId }`, calls the rule and acks the result | There's one connection handler, and all five events share one shape. |
| Order of checks | Parse the payload, then check that the caller is the room master (with the room's row locked), then check the target, then act | A non-master always gets `not_master`, whoever the target is. AC-10 relies on that. |
| What every page sees | One function builds `{ members, bans }` for both `room:members` and the `room:enter` snapshot. `mutedUntil` for the 6 members comes from one Redis `MGET` | The snapshot and the broadcast can't drift apart. |
| Mute clock | The mute functions take the time as an argument, as the grace functions do. The Redis key expires at the end time (`PX`) | Tests check the 5 minutes without waiting. End-to-end tests don't wait 5 minutes: AC-03 is checked by hand. |
| A muted player becomes room master | Handing over and the automatic handover delete the new room master's mute key inside their transaction, while the room's row is locked. Muting writes its key under the same lock. (Planned: after the commit. Changed in the build, see Why) | The spec says a room master can't be muted. With both writes under the lock, a mute and a hand-over to the same player run one after the other, so a muted room master can't result. Deleting a key that doesn't exist is harmless. |
| Ban and the seat | Ban writes `room_bans` and frees the seat in one transaction: `leaveRoom`'s work moved into `leaveRoomIn(tx, …)`, so the ban runs it inside its own. It then reuses the broadcast and the "take their tabs out of the room" steps that `freeSeat` already does | A banned player's tabs leave the room exactly the way a Leave does, and their page learns it from the member list. |
| Join | `banned` joins the existing join errors. The check runs in `takeSeat`, after the room's row is locked | A ban and a join at the same moment take the same lock, so they can't both win. The home form and the room page already show join errors. |
| Room page for a banned player | The server-rendered room page checks the ban and shows "You were banned from this room" instead of **Join this room** | The page already refreshes when its player leaves the member list. No new event is needed. |
| Menus and dialogs | A native `<dialog>` opened with `showModal()` for the two confirmations, which share one component (`confirm-dialog.tsx`), and the Popover API for the Manage menu. No new dependency | Both give Escape and the top layer for free, and the dialog keeps focus inside, which AC-12 needs. |
| End-to-end tests on this PC | Run with `--workers=2` while Windows is short on memory, and only after the dev server answers. Tests that wait in real time (the 5-minute mute, the 2-minute grace) have `@slow` in their titles, so `--grep-invert @slow` skips them | Lessons from spec 001: four browsers plus the dev server ran WSL out of memory, and a run started before the server answers fails at once. |

## Phase 0: Prerequisites

- **User:** merge `feature/001-lobby` into `main`. Spec 002 builds on the lobby, and `main` still holds only the initial commit.
- **Lead:** create the branch `feature/002-room-master-tools` from `main`, and set the spec to `In progress`.

Nothing to install, and no database change yet.

**Done when:** the branch exists, and the gates pass on it unchanged.

## Phase 1: Handing over the role

The room master can hand the role to another player, and the role passes on by itself when their seat frees. No new data: `rooms.master_id` changes hands.

- **Backend developer** (tests first):
  - `room:transfer` in the event contract, with the `not_master`, `no_target` and `invalid` errors.
  - The hand-over function: lock the room, check the caller is room master and the target is seated, update `master_id`, broadcast.
  - The automatic handover in `leaveRoom`. When the leaving player is room master and others remain, `master_id` goes to the earliest `joined_at` among the seated players.
  - Tests:
    - a hand-over;
    - a forged hand-over from a non-master;
    - handing over to yourself or to a player without a seat;
    - Leave by the room master;
    - the grace running out on the room master;
    - the room master away but back in time (the role stays);
    - two hand-overs at the same moment.
- **Frontend developer:**
  - A **Manage** button on each other player's row, shown only to the room master. Its menu has **Make room master** for now.
  - The confirmation dialog, and the reason when the server refuses.
  - "You're now the room master" in a polite live region when the badge moves to you.
  - End-to-end test: the room master hands over the role, and both pages update without a reload.

**Done when:** AC-01 (for the hand-over tool), AC-07, AC-08 and AC-09 pass by hand.

## Phase 2: Mute

The room master mutes a player for 5 minutes, and the server refuses that player's messages.

- **Backend developer** (tests first):
  - `room:mute` and `room:unmute` in the contract. `mutedUntil` on each member. The `muted` error on `chat:send`, with the end time.
  - Mute keys in Redis (`mute:<roomId>:<userId>`), set with an expiry at the end time. Muting again starts a fresh 5 minutes.
  - `chat:send` checks the mute before the rate limit.
  - Handing over and the automatic handover clear the new room master's mute.
  - Tests:
    - mute and unmute;
    - the 5 minutes, with the clock passed in;
    - a muted message refused, and not counted toward the rate limit;
    - the mute survives leaving and rejoining;
    - a forged mute;
    - a muted player who becomes room master.
- **Frontend developer:**
  - **Mute for 5 minutes** and **Unmute** in the Manage menu.
  - The **Muted until HH:MM** tag on the player's row, as text.
  - The muted player's message box is replaced by "You're muted until HH:MM", and comes back by itself at that time. A message already on its way shows "Not sent" with "You're muted".
  - End-to-end test: the room master mutes a player, the player's message box says so, and unmuting brings it back.

**Done when:** AC-02, AC-03, AC-04 and AC-11 pass by hand.

## Phase 3: Ban

The room master bans a player, who loses their seat and can't come back until unbanned.

- **Database expert:** `room_bans` with its primary key on (`room_id`, `user_id`), as the spec's data layer describes. One migration, applied to the development and test databases.
- **Backend developer** (tests first):
  - `room:ban` and `room:unban` in the contract. `bans` in the member list payload.
  - The ban function: in one transaction, write the ban and free the seat. Then broadcast, and take the player's tabs out of the room.
  - The unban function.
  - The `banned` join error, checked in `takeSeat` after the room is locked. A server-side check that the room page can use.
  - Tests:
    - a ban frees the seat, and the player can't join by code;
    - unban lets them join again;
    - banning twice;
    - a forged ban, which is AC-10;
    - a ban and a join by the same player at the same moment: exactly one wins;
    - banning an away player.
- **Frontend developer:**
  - **Ban** in the Manage menu, with its confirmation dialog.
  - The **Banned** section with **Unban**, shown only to the room master and only when someone is banned.
  - The room page's "You were banned from this room" with a link home. "You can't join this room" under the code field.
  - End-to-end test: the room master bans a player, who can't rejoin by code or link, and unbanning lets them back in.

**Done when:** AC-01, AC-05, AC-06 and AC-10 pass by hand.

## Phase 4: Documentation

The lead does this phase, a piece at a time as phases finish.

- README: the new events, `moderation.ts`, and the `room_bans` table in the layout and "How the pieces connect".
- This plan and the spec: record anything the build changed.
- Roadmap: milestone 2's status, and the spec link.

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

You check AC-01 to AC-12 from the spec, by hand, with three players in separate browsers or private windows. No agent runs this phase.
- AC-03 and AC-09 need real waiting: 5 minutes and 2 minutes.
- AC-10 uses the browser console.
- AC-12 needs a keyboard and the browser's device toolbar.

## Who works when

```mermaid
flowchart LR
  P0[Phase 0<br>Prerequisites] --> P1[Phase 1<br>Handing over]
  P1 --> P2[Phase 2<br>Mute]
  P2 --> P3[Phase 3<br>Ban]
  P3 --> P5[Phase 5<br>Final gates]
  P5 --> P6[Phase 6<br>Manual acceptance]
```

In each phase, the backend developer writes the event contract first and tells the frontend developer its shape, then writes the tests and the rules. The frontend developer builds the controls against the contract. In phase 3 the database expert goes first with `room_bans`. Each phase stops for your approval before the next one starts.
