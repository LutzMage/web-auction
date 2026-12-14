# Checklist 006: Camera and microphone

| Spec | Plan | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | `feature/006-camera-and-microphone` |

Owners: **user**, **lead**, **backend** (backend developer), **frontend** (frontend developer), **qa**. When the first item is checked, the spec's status becomes `In progress`.

## Phase 0: Prerequisites

- [x] **user:** Create `feature/006-camera-and-microphone` from `main`.
- [x] **user:** Install `cloudflared` in WSL (needed for AC-03 in phase 3).
- [x] **lead:** Set the spec to `In progress`.
- [x] **qa:** Run the gates on the new branch, unchanged.

## Phase 1: The new room layout

- [x] **frontend:** The Candy Pop layout: the header, the game and the chat at 3 : 2 with Players below, stacked as game, Players, chat below 860px, and the visitor's view.
- [x] **frontend:** `players-panel.tsx`: tiles in a row of six slots (wrapping to 3, then 2), the avatar view, "You" and "Marked", the name, money, presence, points, families and tags, **Manage**, the notices and the Banned list.
- [x] **frontend:** Keyboard use, 360px and 200% zoom for the new layout.
- [x] **frontend:** Update the e2e selectors that break, keeping `<ul aria-label="Players">`.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-13 and AC-14 by hand, and approve moving to phase 2.

## Phase 2: Camera and microphone

- [x] **backend:** The contract: `call` on members, `callId` and `fresh` on `room:enter`, `call:media`, and `call:signal` both ways.
- [x] **backend:** `src/server/call.ts`: the call tab per player, `call:media`, the relay and its checks, clearing the call on a freed seat or a dropped call tab, and `call` in the member builder.
- [x] **backend:** Tests: the call tab on entry and on reconnect, `call:media` replies, `call` in `room:members` and the snapshot, relayed signals with `from`, dropped signals, and a leave or a ban clearing the call.
- [x] **frontend:** `call-mesh.ts` and `use-call.ts`: media, perfect negotiation, tracks on and off, and the 10-second hold.
- [x] **frontend:** The Mic and Camera toggles, the waiting state and the permission messages.
- [x] **frontend:** Video in the tiles, the microphone chip, sound in `Audio` elements, and **Turn on sound**.
- [x] **frontend:** `e2e/call.spec.ts`: two players see each other, the toggles work, a refused permission, and 6 players.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-01, AC-02, AC-04, AC-07, AC-10 and AC-11 by hand, and approve moving to phase 3.

## Phase 3: Mute, speaking, tabs, drops and a second device

- [x] **backend:** Mute: the `muted` refusal, and `mic` off when a mute starts.
- [x] **backend:** `call:here` and `call:moved`.
- [x] **backend:** The tunnel setup: `allowedDevOrigins`, the forwarded headers in the session check, and `AUTH_TRUST_HOST` in `.env.example`.
- [x] **backend:** The Auth.js route builds its URLs on the address the browser used, so a second device can sign in through the tunnel. (Found in manual acceptance.)
- [x] **backend:** Tests: `muted`, a mute turning `mic` off, a second fresh tab taking the call, `call:here`, and an id held by another user.
- [x] **frontend:** Mute on the page: the disabled Mic toggle, the page's own microphone off, and other pages silencing a muted player.
- [x] **frontend:** The speaking ring with its 400 ms hold.
- [x] **frontend:** The older tab's line and **Use the call here**, and "Can't connect to their video and sound" with retries.
- [x] **frontend:** Announcements, keyboard use, 360px and 200% zoom for every new control.
- [x] **frontend:** `e2e/call.spec.ts`: a second tab moves the call, and a muted player's toggle is disabled.
- [x] **qa:** Run the gates.
- [x] **user:** Check AC-03, AC-05, AC-06, AC-08, AC-09 and AC-12 by hand.

## Phase 4: Documentation

- [x] **lead:** README: the call events, `call.ts` and the client call files, how a call connects, and testing on a second device.
- [x] **lead:** Record in the spec and the plan anything the build changed.
- [x] **lead:** Render H · Candy pop again in the design directions page if the canvas changed. (The canvas didn't change: the build matched the page to it.)
- [x] **lead:** Set milestone 6 to `Done` in the roadmap once the spec is `Done`.

## Phase 5: Quality gates

- [x] **qa:** `npm run lint`
- [x] **qa:** `npx tsc --noEmit`
- [x] **qa:** `npm test`
- [x] **qa:** `npm run build`
- [x] **qa:** `npm run test:e2e -- --workers=2` (with the dev server running and answering)

## Phase 6: Manual acceptance

Only the user checks these. Use three players (Hosty, Ana and Bruno), each in their own browser or private window, and a second device for AC-03.

- [x] AC-01: Camera and microphone on
- [x] AC-02: Camera and microphone off
- [x] AC-03: Three windows on two devices
- [x] AC-04: Permission refused, and no camera
- [x] AC-05: Mute silences the microphone
- [x] AC-06: The speaking ring
- [x] AC-07: A reload
- [x] AC-08: A dev server restart
- [x] AC-09: A second tab
- [x] AC-10: Leaving and bans
- [x] AC-11: Six players (end-to-end test)
- [x] AC-12: Keyboard only, and 360px wide
- [x] AC-13: The room layout
- [x] AC-14: The player tiles
- [x] **user:** Commit the work. The lead then sets the spec to `Done`.
