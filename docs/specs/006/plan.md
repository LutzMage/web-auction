# Plan 006: Camera and microphone

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/006-camera-and-microphone` |

## Context

Spec 006 makes players see and hear each other, and redesigns the room page around that.
- The room page moves to the Candy Pop layout: the game and the chat side by side, with the Players panel in one row below them.
- The member list becomes player tiles, each with its camera view, microphone chip and the tags the rows show today.
- Each seated player turns their camera and microphone on or off. Media goes directly between browsers in a WebRTC mesh. Socket.IO relays the setup messages, and a public STUN server helps browsers find each other.
- Mute also silences the microphone, a ring shows who's speaking, one tab per player holds the call, and a tunnel lets a second device join the demo.

Today the room page is one narrow column, and nobody has a camera or microphone. The work grows in three steps that each run on their own:
1. **The new room layout:** the two columns and the Players panel's tiles, with avatars only. Nothing about calls yet.
2. **Camera and microphone:** the toggles, the signaling server, and the mesh. Players see and hear each other on one PC.
3. **Mute, speaking, tabs, drops and a second device:** the rules around the call, and the tunnel for the demo.

The frontend developer has step 1 alone. In steps 2 and 3, the backend developer writes the event contract first and the two work in parallel. Nothing changes in the database, so the database expert sits this spec out. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop) and the reference mock-up, [H · Candy pop](../../design-directions/README.md#h--candy-pop-chosen).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Server code | `src/server/call.ts` holds the call tabs in memory. For each seated player it keeps their call tab: its `callId`, its socket, and its camera and microphone. It also checks and relays signals. `presence.ts` calls it from `room:enter`, from the new `call:*` handlers, and when a seat frees. The member builder adds each member's `call` from it, so `room:members` and the snapshot can't disagree | One module owns the call state, beside presence, which owns the sockets. The spec keeps this state out of Redis. |
| The call tab's id | Each tab makes a random `callId` when it loads, and sends it with `fresh: true` on its first `room:enter` and `fresh: false` on reconnects. The call goes to a fresh tab, to the tab that already holds it, or to any tab once the holder's socket is gone. The server ties each id to its user and refuses an id that another user holds | The id survives a reconnect, so other pages keep their connection to it. A socket id would change and break every connection on each blip. |
| When the call tab drops | When the call tab's socket disconnects, the server clears its `call` and tells the room. Other pages keep a connection whose member is still seated for 10 seconds after their `call` goes null, and close it at once when the member leaves the list. A tab that reconnects in time sends the same `callId` and its camera and microphone again | AC-08: after a dev server restart, the browsers' connections are still alive. They only need the server to learn the call tabs again. |
| Signals | `call:signal` carries `{ to, description }` or `{ to, candidate }`. Zod caps an SDP at 20,000 characters and a candidate at 1,000. The server relays only from a call tab to a call tab in the same room, sets `from` itself, and drops anything else without a reply. There's no rate limit beyond Socket.IO's own | The spec's checks. Rooms are small and joined by code, so a cap per signal is enough for now. |
| Mute on the server | `call:media` with `mic: true` gets `muted` while `mutesOf` says the player is muted. When a mute starts, `call.ts` sets that player's `mic` to false before `room:members` goes out | The server never reports a muted microphone as on. |
| Client code | Three files sit next to the room page:<br>• `call-mesh.ts`, a plain class: the peer connections with MDN's perfect negotiation, the local tracks, and the audio levels. The ICE server list is a constant at its top.<br>• `use-call.ts` connects the mesh to the socket and to React state.<br>• `players-panel.tsx` replaces `member-list.tsx`.<br>`room-live.tsx` keeps owning the socket | The mesh is plain code, kept apart from rendering and easier to reason about. One owner of the socket, as in earlier specs. |
| Negotiation | Each pair has one polite side, the larger `callId`. A connection opens when both members have a `call`. The impolite side adds one audio and one video transceiver and makes the first offer. The polite side answers on the offer's transceivers, so one offer and one answer carry both directions. Turning a device off stops its track and sets the sender's track to null, so the device is released. Turning it on again uses `replaceTrack` on that sender, with no renegotiation | Perfect negotiation lets either side change a connection without collisions. `replaceTrack` keeps toggles quick. Changed during the build: when both sides offered, the polite side's rollback left some pairs with no candidates, and its own transceivers needed a second offer that could be lost. |
| Retries | The server drops a signal sent while the other tab's socket is being replaced, with no reply. So while a connection isn't up, the impolite side rolls back any pending offer and calls `restartIce()`: after 3 seconds if it's still `new`, else after 8, doubling up to 30 seconds, until it connects or the member leaves. Both sides show "Can't connect to their video and sound" when the connection fails or isn't up after 8 seconds. The page ignores `not_call_tab` replies: `call:moved` and the member list already say when the call left | Added during the build. React's dev double mount, and any reconnect, lost an offer about once in 14 calls, and the connection then stayed `new` for good. A click that beats the tab's own `room:enter` gets `not_call_tab` too, and treating it as a move tore calls down. |
| What a tile shows | The tile shows the camera from the member's `call.camera`, never from track events. Each peer's sound plays in its own `Audio` element, kept out of the page, so sound keeps playing with the camera off. That element is muted while the member's `mutedUntil` is in the future | The server's state decides. A tampered page can't show itself as on, or be heard while muted. |
| Speaking ring | One `AudioContext` per page, in `levels.ts`. Each audio track, the page's own included, gets an `AnalyserNode` (2,048 samples, about 43 ms) read 10 times a second. The ring turns on above an RMS level of 0.012 and stays on at least 400 ms after the level drops. The context resumes on any click or key press, since browsers start it suspended | That hold keeps the ring from flashing more than 3 times a second, the guidelines' rule. |
| Sound the browser blocks | If `play()` on an `<audio>` element is refused, the panel shows **Turn on sound**. A click plays every element again | The spec's rule, with one button for all players. |
| Camera settings | `getUserMedia` asks for 640×360 at up to 24 frames per second. Echo cancellation and noise suppression stay on, as browsers default | The spec's upload budget for 5 copies of the video. |
| Layout | `room-live.tsx` lays out the room with CSS grid areas. Above 860px: the game and the chat side by side at 3 : 2, with Players below, across the full width. Below 860px: the game, Players, then the chat. The tile row is `grid-cols-2`, then `sm:grid-cols-3`, then `lg:grid-cols-6`. A visitor who isn't seated gets the join form and the Players panel, with no toggles | Grid areas reorder the panels for phones without moving any markup. |
| Tests that use the member list | The tile list keeps `<ul aria-label="Players">` with one `<li>` per player, plus each player's name and tag text. The frontend developer updates whatever e2e selectors break | Today's e2e tests find players that way, and they stay a check on the redesign. |
| End-to-end call tests | `e2e/call.spec.ts` sets Chromium's `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream` with `test.use`, and grants camera and microphone to each context. It checks that videos play (`videoWidth > 0`). One test has 6 players. Headless Chromium in WSL needs `--disable-features=WebRtcHideLocalIpsWithMdns` to connect. `e2e/call-blocked.spec.ts` launches Chromium with `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, so no pair can connect and "Can't connect" shows. Launch options can't change inside one file | No change to the shared Playwright config, and every connection stays on localhost. |
| The tunnel | `allowedDevOrigins: ["*.trycloudflare.com"]` in `next.config.ts`. The session check, moved from `server.ts` to `src/server/session.ts` so it can be tested, passes the handshake's `x-forwarded-proto` and `x-forwarded-host` to Auth.js. `npm run dev` needs no `AUTH_TRUST_HOST`, because Auth.js trusts the host outside production. `.env.example` has it commented out, for a production build behind a tunnel. Behind the tunnel, Auth.js uses its `__Secure-` cookie, and the check has to know the page came over HTTPS to read it. The Auth.js route rebuilds the request URL on `x-forwarded-host`, else `Host`, before Auth.js reads it: a custom server hands route handlers `localhost:3000` whatever address the browser used, and the sign-in form posted a phone to its own localhost. Found in manual acceptance | AC-03. Without these, the sign-in, the page assets or the socket's session check fail over the tunnel. |

## Phase 0: Prerequisites

- **User:** create `feature/006-camera-and-microphone` from `main`. Done already.
- **User:** install `cloudflared` in WSL (Ubuntu-E). It's only needed for AC-03, in phase 3.
- **Lead:** set the spec to `In progress`.
- **QA:** run the gates on the new branch, unchanged.

**Done when:** the gates pass on the new branch.

## Phase 1: The new room layout

The room page takes the Candy Pop layout, and the Players panel becomes tiles. There's no camera yet: every tile shows the avatar.

- **Frontend developer:**
  - The layout:
    - the header;
    - the game and the chat at 3 : 2, with Players below;
    - stacked below 860px as game, Players, chat;
    - the visitor's view.
  - `players-panel.tsx`:
    - tiles in seat order, in a row of six slots that wraps to 3 and then 2;
    - the 4:3 view with the avatar;
    - "You", plus "Marked" during an auction;
    - the name, money, presence, points and cards per family;
    - today's tags;
    - **Manage** across the bottom for the room master;
    - the notices and the Banned list.
  - Keyboard use, 360px and 200% zoom for the new layout.
  - Update the e2e selectors that break. The existing e2e suite passes.

**Done when:** AC-13 and AC-14 pass by hand.

## Phase 2: Camera and microphone

Players turn their camera and microphone on and off, and see and hear each other on one PC.

- **Backend developer** (tests first):
  - The contract in `src/lib/events.ts`:
    - `call` on each member;
    - `callId` and `fresh` on `room:enter`;
    - `call:media` with its errors;
    - `call:signal` both ways.
  - `src/server/call.ts`:
    - the call tab per player, and the rule for who holds it;
    - `call:media`;
    - the relay with its checks;
    - clearing a player's call when their seat frees or their call tab disconnects;
    - `call` in the member builder.
  - Tests with socket clients, like `presence.test.ts`:
    - the call tab on entry, and a reconnect keeping it;
    - `call:media` replies, and `call` in `room:members` and the snapshot;
    - a signal relayed with `from` set by the server;
    - signals dropped when they're malformed, oversized, for another room, or not from a call tab;
    - a leave or a ban clearing the call.
- **Frontend developer:**
  - `call-mesh.ts` and `use-call.ts`: media, perfect negotiation, tracks on and off, and the 10-second hold before closing.
  - The Mic and Camera toggles in the panel heading, with the waiting state and the permission messages.
  - Video in the tiles, the microphone chip, and sound in `Audio` elements kept out of the page.
  - **Turn on sound**.
  - `e2e/call.spec.ts`:
    - two players see each other's video, and the toggles work;
    - a refused permission keeps the toggle off;
    - 6 players all play the other 5 videos.

**Done when:** AC-01, AC-02, AC-04, AC-07, AC-10 and AC-11 pass by hand.

## Phase 3: Mute, speaking, tabs, drops and a second device

- **Backend developer** (tests first):
  - Mute: the `muted` refusal, and `mic` set to false when a mute starts.
  - `call:here` and `call:moved`: a fresh tab takes the call, and **Use the call here** takes it back.
  - The tunnel setup: `allowedDevOrigins`, the forwarded headers in `server.ts`'s session check, and `AUTH_TRUST_HOST` in `.env.example` with a comment.
  - Tests:
    - `muted` with `mutedUntil`;
    - a mute turning `mic` off in `room:members`;
    - a second fresh tab taking the call while the first gets `call:moved`;
    - `call:here`;
    - an id held by another user is refused.
- **Frontend developer:**
  - Mute: the Mic toggle disabled with "Muted until 14:05", the page's own microphone turned off, and other pages silencing a muted player.
  - The speaking ring, with its 400 ms hold.
  - The older tab: "The call is in your other tab" and **Use the call here**.
  - "Can't connect to their video and sound" when a connection fails, with retries.
  - Announcements in the panel's live region. Keyboard use, 360px and 200% zoom for every new control.
  - `e2e/call.spec.ts`: a second tab moves the call, and a muted player's toggle is disabled.

**Done when:** AC-03, AC-05, AC-06, AC-08, AC-09 and AC-12 pass by hand.

## Phase 4: Documentation

The lead does this phase, a piece at a time as phases finish.

- README:
  - the call events;
  - `src/server/call.ts` and the client call files;
  - how a call connects, in "How the pieces connect";
  - testing on a second device with the tunnel.
- The spec and this plan: record anything the build changed.
- The design directions page: render H · Candy pop again if the canvas changes during the build.
- Roadmap: milestone 6's status.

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
- Every window on the same PC shares one camera. Chrome lets several tabs use it at once.
- AC-03 needs `cloudflared tunnel --url http://localhost:3000` running in WSL, and a second device on the tunnel's `https://` address. Stop the tunnel afterwards.
- AC-04 needs the camera blocked: refuse the prompt, or block it in the browser's site settings. For "No camera found", use a device without a camera, or turn the camera off in the system settings.
- AC-08 needs a save to `server.ts` while the call is on.
- AC-11 is the 6-player end-to-end test.
- AC-12 needs a keyboard, a screen reader and the browser's device toolbar.

## Who works when

```mermaid
flowchart LR
  P0[Phase 0<br>Prerequisites] --> P1[Phase 1<br>Room layout]
  P1 --> P2[Phase 2<br>Camera and microphone]
  P2 --> P3[Phase 3<br>Mute, speaking, tabs,<br>drops, second device]
  P3 --> P5[Phase 5<br>Final gates]
  P5 --> P6[Phase 6<br>Manual acceptance]
```

Phase 1 is the frontend developer's alone. In phases 2 and 3, the backend developer writes the event contract first and tells the frontend developer its shape. Then the backend developer writes the tests and the server rules, while the frontend developer builds against the contract. Each phase stops for your approval before the next one starts.
