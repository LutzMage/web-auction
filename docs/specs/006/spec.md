# Spec 006: Camera and microphone

| Author | Spec ID | Status | Branch | Last Updated |
| --- | --- | --- | --- | --- |
| Camilo C. Pacheco | 006 | Done | `feature/006-camera-and-microphone` | 2026-12-13 |

## Summary

Players in a room see and hear each other. Each seated player turns their camera and microphone on or off. Video and audio travel directly between browsers in a WebRTC mesh of up to 6 players, with Socket.IO relaying the setup messages and a public STUN server finding the way. Muting a player also silences their microphone, and a ring shows who's speaking. The room page moves to the Candy Pop layout: the game and the chat sit side by side, and below them a redesigned Players panel shows everyone in one row of tiles, each with its camera. This is [milestone 6 of the roadmap](../../roadmap.md#6-camera-and-microphone). Its lessons are WebRTC, signaling, STUN and TURN, and browser media permissions.

## Rules

### Who's in the call

- **Every seated member with the room page open is in the call**, players and watchers alike. Rooms have 6 seats, so a call has at most 6 people. Nobody presses "join": a player hears and sees whoever has their camera or microphone on.
- **Off by default.** Camera and microphone start off whenever the room page opens, including after a reload. Nothing turns on without the player's click.
- **Each one is separate:** a player can have only the microphone on, only the camera, both or neither, at any time, in a game or not.
- **The first time,** the browser asks for permission. If the player refuses, or there's no camera or microphone, the page explains and the button stays off. Chat, the game and the other players' video keep working.
- **Turning the camera off releases it.** The camera's light goes off, and other players' pages remove the video. The same goes for the microphone.

### One tab per player

- A player may have the room open in several tabs, but **only one tab is in the call: the newest one to open the room.**
- An older tab stops its camera and microphone, plays nothing, and says "The call is in your other tab", with a **Use the call here** button that moves the call back.
- Nobody hears a player twice, and nobody sends twice.

### Drops, leaves and bans

- **A short drop** (the connection to the server blips, or the dev server restarts) doesn't turn anything off. Video and audio keep flowing directly between browsers. When the page reconnects to the server, it reports its camera and microphone again, so the other pages show the right state.
- **Leaving the room, losing the seat, or a ban** ends that player's call at once on every page: their video and sound go away.
- **When a connection to one player fails,** for example a network that blocks direct connections, that player's tile says "Can't connect to their video and sound", and the page tries again. Everything else keeps working. A TURN server for these networks comes later (see out of scope).

### Mute

Muting a player (spec 002) blocks the chat and, from now on, the microphone too:

- **The muted player's microphone turns off.** Their microphone button is disabled and shows when the mute ends. The server refuses to mark their microphone on until it ends.
- **Every other page silences them** while the mute lasts, even if their own page kept sending. What others hear doesn't depend on the muted player's page.
- **The camera stays as it was.** Mute is about sound.
- **When the mute ends,** early or on time, the microphone stays off until the player turns it on.

### Speaking

- **A ring shows who's speaking,** around their tile in the Players panel, whether their camera is on or off.
- **It shows for the player too,** so they can check that their microphone works.
- **No ring** while a player's microphone is off, or while they're muted.

## How a call connects

```mermaid
sequenceDiagram
  participant A as Ana's page
  participant S as Server
  participant B as Bruno's page
  participant T as STUN server
  A->>S: call:media camera on
  S->>B: room:members, Ana's camera on
  A->>S: call:signal to Bruno: offer
  S->>B: call:signal from Ana: offer
  B->>S: call:signal to Ana: answer
  S->>A: call:signal from Bruno: answer
  A->>T: what's my public address?
  B->>T: what's my public address?
  A-->>B: address candidates, both ways through the server
  A->>B: video and audio, directly between the browsers
```

The server only relays the setup messages. Video and audio never pass through it.

## Technologies

- **WebRTC in the browser,** with no library: `getUserMedia` for the camera and microphone, and one `RTCPeerConnection` per other player in the call. The page follows the "perfect negotiation" pattern from MDN, so either side can change a connection without the two colliding. Each pair has one polite and one impolite side, decided by comparing ids. The impolite side makes the first offer, and the polite side answers on the offer's own audio and video, so one offer and one answer carry both directions. While a connection isn't up, the impolite side sends a fresh offer, waiting longer each time, because a setup message sent while the other tab is reconnecting is lost. Libraries like simple-peer add little at this size and aren't maintained.
- **The mesh:** every page connects to every other page in the call, so with 6 players each page sends 5 copies of its video. The camera asks for 640×360 at up to 24 frames per second to keep that upload within a home connection. Echo cancellation and noise suppression stay on, as browsers default.
- **Signaling over Socket.IO:** offers, answers and address candidates go through the server to one tab, never broadcast. The server checks the shape with Zod, caps the size, and only relays between call tabs in the same room (see Security).
- **STUN:** a public STUN server (`stun:stun.l.google.com:19302`) tells each browser its public address. The list of servers is one constant, so a TURN server can be added later.
- **The speaking ring:** the Web Audio API measures each audio track's level a few times a second, with one shared audio context per page. The ring lights up above a threshold.
- **Sound that the browser holds back:** browsers may block playing sound until the player clicks. When that happens, the page shows **Turn on sound**, and one click starts every player's audio.
- **Testing on a second device:** cameras and microphones only work on HTTPS pages or on localhost. For the demo, a Cloudflare quick tunnel run from WSL (`cloudflared tunnel --url http://localhost:3000`) gives a temporary `https://….trycloudflare.com` address. It needs no account. The page and signaling go through Cloudflare, while video and audio still go directly between browsers. The development setup must accept that address: the sign-in, the socket's session check and Next's development origins.
- **End-to-end tests:** Playwright's Chromium runs with a fake camera and microphone and the permissions granted, so tests can check that video plays and that the controls work.

## Data layer

**Nothing changes in PostgreSQL or Redis.** Which tab is in the call and whether its camera and microphone are on live with the sockets, in the server's memory. A restart loses them, but every page reports its state again when it reconnects. Mutes already live in Redis (spec 002).

## Real-time events

New and changed events (in `src/lib/events.ts`):

| Event | Direction | Payload | Reply |
| --- | --- | --- | --- |
| `room:members` | server → room | A member gains `call`: null when they have no tab in the call. Otherwise `{ id, camera, mic }`, where `id` names their call tab | |
| `room:enter` | client → server | Gains `callId`, a random UUID the tab makes when it loads and keeps across reconnects, and `fresh`, true on the tab's first entry | The tab becomes its player's call tab if it's fresh, already holds the call, or the tab that held it is gone. An older tab gets `call:moved` |
| `call:here` | client → server | none | `ok`. The tab becomes the call tab, and the older one gets `call:moved`. From a tab without a seat, or one that holds the call already, `ok` changes nothing |
| `call:moved` | server → one tab | none | |
| `call:media` | client → server | `{ camera: boolean, mic: boolean }` | `ok`, or an error: `not_call_tab`, `invalid` for a malformed payload, or `muted` with `mutedUntil` when `mic` is true during a mute |
| `call:signal` | client → server | `{ to, description }` or `{ to, candidate }`, where `to` is a call tab's `id`. A description is an offer, an answer, a provisional answer or a rollback (which has no SDP) | none. A signal that fails a check is dropped |
| `call:signal` | server → one tab | `{ from, description }` or `{ from, candidate }`, where `from` is the sender's call tab `id` | |

A mute or its end already sends `room:members` with `mutedUntil` (spec 002). Pages use that to silence a muted player.

## UI behavior

The pages follow [the design guidelines](../../design-guidelines.md) and their reference mock-up, **H · Candy pop** on the [design canvas](https://claude.ai/artifact/3omekbWKbg9Q1WT8AZicxq#artboard-Candy). The mock-up now shows the Players panel with cameras, and the guidelines describe its player tile and its toggles.

### The room layout

Today the room page stacks the header, the Players panel, the game panel and the chat in one narrow column. It moves to the Candy Pop layout:

- **The page** is up to 1232px wide, centered.
- **The header** runs across the top, with no card around it: the logo and "Web Auction", a pill with the room code, then **Copy code** and **Leave room**.
- **Two columns** sit under the header, about 3 : 2.
  - The main column holds the game panel: the item, the timer, the current offer and the offer form.
  - The side column holds the chat.
- **The Players panel** runs the full width below both columns.
- **Below about 860px,** everything stacks: the game panel, then Players, then the chat. Players come before the chat, so faces stay near the auction on a phone.
- **A visitor who isn't seated** sees the join form in the main column, and the Players panel below it. Visitors aren't in the call.
- **Every panel keeps what it does today.** Only where panels sit, and how the Players panel looks, change.

### The Players panel

The list of member rows becomes a single row of player tiles, in seat order.
- **The row has six slots,** one per seat. With fewer than 6 players the last slots stay empty, so a tile doesn't change size when someone joins or leaves.
- **On narrower screens the row wraps:** three tiles per row on tablets, two on phones.

- **The heading,** "Players · 5 of 6", has the player's own **Mic** and **Camera** toggles on its right.
- **Each tile** has, from top to bottom:
  - **The view,** 4:3. It shows the player's video while their camera is on, with the player's own video mirrored. With the camera off, it shows their seat-colored avatar.
  - **On the view:** a "You" pill on the player's own tile and a "Marked" pill on the marked player's tile during an auction, both top left. A microphone chip sits bottom right, crossed out when the microphone is off.
  - **Under the view:** the name and the money. Then "online" or "away", with points and cards per family as today. Then the tags that exist today: "Room master", "Done", "Out of money", "Watching" and "Muted until 21:45".
  - **For the room master,** **Manage** runs the full width at the bottom of every other player's tile.
- **The speaking ring** goes around the view.
- **"Can't connect to their video and sound"** takes the view's place, in the danger colors, while that connection fails.
- **The panel's notices** stay above the tiles: reconnecting, "You're now the room master", and refused actions. The room master's **Banned** list stays under them.

### The call controls

- **The Mic and Camera toggles** keep their label and show their state with a crossed-out icon and their fill, as the guidelines describe. While the browser asks for permission, the toggle shows it's waiting. Only seated players get them.
- **Messages under the heading:**
  - "Your browser blocked the camera. Allow it in the site settings, then try again."
  - "No camera found." or "No microphone found."
  - "Muted until 14:05", with the Mic toggle disabled.
  - **Turn on sound**, when the browser holds sound back.
- **In an older tab,** the toggles give way to "The call is in your other tab" and **Use the call here**. When no tab holds the call (the call tab closed), a tab still in the room shows "The call isn't on this tab" with the same button.
- **"Can't connect to their video and sound"** shows on a tile when its connection fails, or isn't up after 8 seconds, and goes away once it connects.

### Keyboard, screen readers and small screens

- **The toggles** are buttons with `aria-pressed`, at least 44px, with visible focus.
- **Each video** has a text alternative ("Ana's camera"), and each microphone chip says its state ("Microphone off").
- **Changes are announced** through the panel's existing live region: permission problems, the call moving to another tab, and a mute turning the microphone off.
- **The ring is decorative,** hidden from screen readers, since the sound itself says who's speaking.
- **At 360px,** nothing scrolls sideways. The room works at 200% zoom.

## Security and privacy

- **Media stays between the players.** It goes directly from browser to browser, so the server never sees or stores it. Nothing is recorded.
- **Addresses are visible.** In a mesh without a TURN server, each player's browser learns the other players' IP addresses, and the STUN server sees each player's. That's acceptable among friends joining by code. A TURN server that relays everything would hide them, and is out of scope.
- **The server only relays signals within a room.**
  - The sender must be a seated member's call tab.
  - The recipient must be a call tab in the same room.
  - The shape and size are checked with Zod.
  - `from` is set by the server, so a player can't pose as another.
- **Mute is enforced on both ends.** The server refuses `mic: true` during a mute, and every other page silences a muted player whatever their page sends. A tampered page still isn't heard.
- **A ban or a leave** takes the player out of the room's channel, so no further signal reaches them or comes from them. The other pages close their connection.
- **Nothing turns on by itself.** The camera and microphone only start on a click, the browser's own indicator shows when they're on, and turning one off releases the device.
- **The tunnel is public while it runs:** anyone with its address can open the dev server, and guests need no account. Stop it after testing.

## Acceptance criteria

Use players Hosty (room master), Ana and Bruno, each in their own browser or private window on this PC, over `http://localhost:3000`, unless a criterion says otherwise.

- **AC-01:** Ana turns on her camera and microphone. The browser asks for permission the first time. Bruno and Hosty see Ana's video in her tile and hear her, and her microphone chip shows it on, on every page.
- **AC-02:** Ana turns her camera off. Her tile shows her avatar again on every page, and her camera's light goes off. With her microphone off, nobody hears her, and her chip is crossed out on every page.
- **AC-03:** Three windows on two devices see and hear each other. The second device opens the tunnel's `https://` address, signs in as a guest and joins by code.
- **AC-04:** Ana refuses permission. The page explains how to allow it, the button stays off, and Ana still sees Bruno's video and hears him. A device with no camera shows "No camera found."
- **AC-05:** Hosty mutes Ana while her microphone is on. It turns off, her button is disabled and shows when the mute ends, nobody hears her, and her camera stays on. After Hosty unmutes her, the microphone stays off until she turns it on.
- **AC-06:** When Ana talks, a ring shows around her tile, with her camera on or off. There's no ring while her microphone is off or she's muted. Ana sees her own ring.
- **AC-07:** Ana reloads. Her camera and microphone are off, and the other pages show her avatar. She turns them on again, and everyone sees and hears her. If the browser holds sound back after the reload, **Turn on sound** appears, and one click brings back everyone's sound.
- **AC-08:** With cameras and microphones on, a save to `server.ts` restarts the dev server. Video and sound keep going, or come back within 10 seconds, without a reload. The icons are right on every page.
- **AC-09:** Ana opens the room in a second tab. The call moves there: the first tab shows "The call is in your other tab" with **Use the call here**, and nobody hears Ana twice. Pressing it moves the call back.
- **AC-10:** When Bruno leaves the room, or Hosty bans him, his video and sound leave every page at once.
- **AC-11:** The end-to-end call test connects 6 players with Chromium's fake camera and microphone, and every page plays the other 5 videos.
- **AC-12:** The Mic and Camera toggles and **Use the call here** work with the keyboard alone, with visible focus, and a screen reader announces whether each is on. At 360px the tiles have two columns and nothing scrolls sideways.
- **AC-13:** At 1280px wide, the room shows the game panel and the chat side by side, with the Players panel below them in one row, as in the mock-up. Below 860px they stack: the game, Players, then the chat. Joining, offers, the chat and a whole game work as before.
- **AC-14:** Each tile shows the player's name, money, points and cards per family, and their tags, matching the old member rows. The marked player's tile shows "Marked" during an auction. Hosty's view has **Manage** on every other tile, and mute, ban and "Make room master" work from it. Hosty's Banned list still shows under the tiles.

## Out of scope

- **A TURN server.** Players on networks that block direct connections see "Can't connect to their video and sound". The roadmap lists it under Later.
- **More than 6 people, or a media server (SFU)** that forwards streams instead of a mesh.
- **Choosing devices** on the page. The browser's default camera and microphone are used, or whichever the browser's permission prompt offers.
- **Screen sharing, recording,** background blur and filters.
- **Volume per player,** or silencing the room for oneself without muting anyone.
- **Moderating video:** the room master can't turn off someone's camera. A ban removes them.
- **Speech to text and spoken offers** (milestone 7).
- **A permanent tunnel or a deploy.** The quick tunnel is for testing only.
- **The offer bar fixed to the bottom on phones,** which the design guidelines suggest, and restyling pages other than the room.
