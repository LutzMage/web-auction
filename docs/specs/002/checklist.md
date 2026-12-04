# Checklist 002: Room master tools

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/002-room-master-tools` |

Owners: **user**, **lead**, **db** (database expert), **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [x] **user:** Merge `feature/001-lobby` into `main`.
- [x] **lead:** Create the branch `feature/002-room-master-tools` from `main` and set the spec to `In progress`.
- [x] **qa:** Run the gates on the new branch, unchanged.

## Phase 1: Handing over the role

- [x] **backend:** `room:transfer` in `src/lib/events.ts`, with the `not_master`, `no_target` and `invalid` errors and its Zod schema.
- [x] **backend:** The hand-over function in `src/server/moderation.ts`: lock the room, check the caller is room master and the target is seated, update `master_id`, broadcast.
- [x] **backend:** The automatic handover in `leaveRoom`: the room master's seat frees, and the earliest-seated remaining player becomes room master in the same transaction.
- [x] **backend:** Tests: hand-over, forged hand-over, self or unseated target, Leave by the room master, grace running out on the room master, room master back in time, two hand-overs at once.
- [x] **frontend:** **Manage** button on each other player's row, for the room master only, with **Make room master**.
- [x] **frontend:** Confirmation dialog (`<dialog>`, Escape, focus back to Manage), and the server's reason when refused.
- [x] **frontend:** "You're now the room master" in a polite live region.
- [x] **frontend:** End-to-end test: hand over the role, and both pages update without a reload.
- [x] **qa:** Run the gates.
- [ ] **user:** Check AC-01 (hand-over tool), AC-07, AC-08 and AC-09 by hand, and approve moving to phase 2.

## Phase 2: Mute

- [ ] **backend:** `room:mute` and `room:unmute` in the contract, `mutedUntil` on each member, and the `muted` error on `chat:send`.
- [ ] **backend:** Mute keys in Redis with an expiry at the end time; muting again starts a fresh 5 minutes.
- [ ] **backend:** `chat:send` checks the mute before the rate limit.
- [ ] **backend:** Handing over and the automatic handover clear the new room master's mute.
- [ ] **backend:** Tests: mute and unmute, the 5 minutes with the clock passed in, muted messages refused and not counted, the mute survives a rejoin, forged mute, a muted player becoming room master.
- [ ] **frontend:** **Mute for 5 minutes** and **Unmute** in the Manage menu.
- [ ] **frontend:** **Muted until HH:MM** tag on the player's row, as text.
- [ ] **frontend:** The muted player's message box says "You're muted until HH:MM" and comes back by itself; a message on its way shows "Not sent" with "You're muted".
- [ ] **frontend:** End-to-end test: mute shows on both pages, and unmute brings the message box back.
- [ ] **qa:** Run the gates.
- [ ] **user:** Check AC-02, AC-03, AC-04 and AC-11 by hand, and approve moving to phase 3.

## Phase 3: Ban

- [ ] **db:** Add `room_bans` with the primary key on (`room_id`, `user_id`). Generate and apply the migration.
- [ ] **backend:** `room:ban` and `room:unban` in the contract, and `bans` in the member list payload.
- [ ] **backend:** The ban function: write the ban and free the seat in one transaction, then broadcast and take the player's tabs out of the room.
- [ ] **backend:** The unban function.
- [ ] **backend:** The `banned` join error, checked in `takeSeat` after the room is locked, and a ban check for the room page.
- [ ] **backend:** Tests: ban frees the seat and blocks the code, unban lets them back, banning twice, forged ban (AC-10), ban and join at the same moment, banning an away player.
- [ ] **frontend:** **Ban** in the Manage menu, with its confirmation dialog.
- [ ] **frontend:** **Banned** section with **Unban**, for the room master only, hidden when empty.
- [ ] **frontend:** "You were banned from this room" on the room page, and "You can't join this room" under the code field.
- [ ] **frontend:** End-to-end test: ban, no rejoin by code or link, unban, rejoin.
- [ ] **qa:** Run the gates.
- [ ] **user:** Check AC-01, AC-05, AC-06 and AC-10 by hand.

## Phase 4: Documentation

- [ ] **lead:** README: the new events, `src/server/moderation.ts`, and `room_bans`.
- [ ] **lead:** Record in the spec and the plan anything the build changed.
- [ ] **lead:** Set milestone 2 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [ ] **qa:** `npm run lint`
- [ ] **qa:** `npx tsc --noEmit`
- [ ] **qa:** `npm test`
- [ ] **qa:** `npm run build`
- [ ] **qa:** `npm run test:e2e -- --workers=2` (with the dev server running and answering)

## Phase 6: Manual acceptance

Only the user checks these. Use three players (Hosty, Ana and Bruno), each in their own browser or private window.

- [ ] AC-01: Only the room master sees the tools
- [ ] AC-02: Mute
- [ ] AC-03: The mute ends after 5 minutes, or earlier with Unmute
- [ ] AC-04: The mute survives leaving and rejoining
- [ ] AC-05: Ban
- [ ] AC-06: Unban
- [ ] AC-07: Hand over the role
- [ ] AC-08: The room master leaves
- [ ] AC-09: The room master's grace
- [ ] AC-10: A forged ban is refused
- [ ] AC-11: A muted player who becomes room master is unmuted
- [ ] AC-12: Keyboard only, and 360px wide
- [ ] **user:** Commit the work. The lead then sets the spec to `Done`.
