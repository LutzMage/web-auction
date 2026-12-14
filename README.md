# Web Auction

A multiplayer auction game for learning real-time web development with Next.js. Players join a room by code, chat, turn on camera and microphone, and bid against a 10-second clock. The rules, goals and open questions are in [docs/intent.MD](docs/intent.MD).

## Stack

| Piece | Role |
| --- | --- |
| [Next.js 16](https://nextjs.org) (App Router, Cache Components) + TypeScript + Tailwind CSS 4 | Pages, Server Components, Server Actions |
| [Socket.IO](https://socket.io) | Real-time events, served by the custom server in `server.ts` |
| WebRTC (built into browsers) | Camera and microphone in a mesh of up to 6 players. Socket.IO relays the setup messages, and Google's public STUN server helps browsers find each other |
| [Auth.js v5](https://authjs.dev) | Guest sign-in with a nickname |
| PostgreSQL + [Drizzle ORM](https://orm.drizzle.team) | Permanent data and migrations |
| Redis + [ioredis](https://github.com/redis/ioredis) | Seat grace deadlines, rate limits, mutes, the running auctions and the breaks between turns |
| [Zod](https://zod.dev) | Validates everything clients send |

## Requirements

- Linux, macOS or WSL (Ubuntu)
- Node.js 20.9 or newer (developed on Node 24)
- PostgreSQL and Redis

On Windows, the project can sit on a Windows drive (this one lives at `E:\Projects\web-auction`, which is `/mnt/e/Projects/web-auction` in WSL), but run Node and every `npm` command from WSL: `node_modules` holds Linux binaries. File watchers in WSL don't notice edits that Windows apps make on `/mnt/...` drives, so there `npm run dev` polls for changes once a second. That costs some CPU and makes reloads a little slower.

## Setup

Install Redis and create the database (Ubuntu/WSL, once):

```bash
sudo apt-get install -y postgresql redis-server
sudo -u postgres psql -c "CREATE ROLE auction LOGIN PASSWORD 'auction'" -c "CREATE DATABASE auction OWNER auction"
sudo -u postgres psql -c "CREATE DATABASE auction_test OWNER auction"
```

The tests use `auction_test`: always the development database's name plus `_test`, so they never touch your data.

Then, in the project folder:

```bash
npm install
cp .env.example .env    # then set AUTH_SECRET, e.g. to the output of: openssl rand -base64 32
npm run db:migrate
npx playwright install --with-deps chromium   # browser for the end-to-end tests (asks for sudo)
npm run dev
```

Open http://localhost:3000 and sign in as a guest. "Real-time server: connected" means the browser reached Socket.IO with your session. Use a private window to sign in as a second player. Windows on one PC share its camera.

### Calls from a second device

Browsers only allow the camera and microphone on `https://` pages or on localhost, so another device needs an HTTPS address. A Cloudflare quick tunnel gives one, with no account (install `cloudflared` in WSL first):

```bash
cloudflared tunnel --url http://localhost:3000
```

Open the `https://….trycloudflare.com` address it prints on the other device, sign in as a guest and join by code. `npm run dev` already accepts that address: `next.config.ts` allows it in `allowedDevOrigins`, the Auth.js route (`src/app/api/auth/[...nextauth]/route.ts`) builds its URLs on the address the browser used, and the socket's session check passes on the tunnel's `x-forwarded-*` headers. Without the route's fix, a custom server hands Auth.js `localhost:3000`, and the sign-in form would send the other device to its own localhost. Only video and audio skip the tunnel, going directly between the browsers. Anyone with the address can reach your dev server, so stop the tunnel (Ctrl+C) when you're done.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts Next.js and Socket.IO in development. Pages hot-reload; changes to `server.ts` or anything it imports restart the server |
| `npm run build` | Production build |
| `npm start` | Runs the production build |
| `npm run lint` | ESLint |
| `npm test` | Unit and integration tests (Vitest) against `auction_test`, migrated first |
| `npm run test:e2e` | End-to-end tests (Playwright) against the dev server at http://localhost:3000. Start `npm run dev` first. Tests tagged `@slow` wait in real time (a 5-minute mute, a 2-minute grace) or run 6 players in a call; skip them with `npm run test:e2e -- --grep-invert @slow`. The auction tests wait out real 10-second countdowns, and the game tests play whole games (under a minute each). The call tests use Chromium's fake camera and microphone. On a PC with little memory, add `--workers=2` |
| `npm run db:generate` | Writes a SQL migration to `drizzle/` from the tables in `src/db/schema.ts` |
| `npm run db:migrate` | Applies migrations that haven't run yet |

## Layout

```
server.ts                           Next.js and Socket.IO on one port; checks who each socket belongs to (server/session.ts)
vitest.config.mts                   Unit and integration tests; points them at the test database
vitest.global-setup.ts              Migrates the test database and empties test Redis (database 1) before each run
playwright.config.ts                End-to-end tests
e2e/                                End-to-end tests (*.spec.ts)
src/
  app/
    api/auth/[...nextauth]/route.ts Auth.js endpoints
    page.tsx                        Home: sign-in, create a room, join with a code, your current seat
    rooms/[code]/                   Room page: code, join and leave. room-live.tsx owns the socket and
                                    lays out the game, the chat and Players;
                                    players-panel.tsx (the player tiles, the Mic and Camera toggles)
                                    and chat-panel.tsx show what it receives;
                                    manage-menu.tsx and confirm-dialog.tsx hold the room master tools;
                                    auction-panel.tsx is the game panel: Start game, the turn
                                    line, the auction and the bid box, the break with Next card,
                                    and the results; game-text.ts writes cards per family and the
                                    game over line; bid-reason.ts turns refused offers into text;
                                    call-mesh.ts holds the peer connections, use-call.ts ties them to
                                    the socket and React, levels.ts measures who's speaking
    socket-status.tsx               Client component that opens the socket
  components/                       Shared UI: button styles, the code field, submit buttons
  auth.ts                           Auth.js config (guest sign-in)
  db/schema.ts                      Database tables
  db/index.ts                       Drizzle client
  lib/events.ts                     Socket.IO event names, payload types and Zod schemas, shared by server and pages
  lib/socket.ts                     Browser Socket.IO client, typed with lib/events.ts
  lib/redis.ts                      Redis client (server only)
  lib/room-code.ts                  Room code alphabet, normalizing and checking (browser-safe)
  server/io.ts                      Shares the Socket.IO server with Server Actions (getIo)
  server/rooms.ts                   Rooms and seats: create, join, leave, bans at join, passing on the room master
                                    role, the join rate limit
  server/session.ts                 Asks Auth.js who owns a socket's cookie
  server/presence.ts                Socket events (room:enter, chat:send, the room master tools, game:start,
                                    game:next, auction:bid, call:*), online and away, broadcasts, the grace and
                                    game sweeps
  server/call.ts                    Calls: each player's call tab, its camera and microphone, and where a signal
                                    may go (in memory)
  server/game.ts                    Games: start, turns (card and mark), the break and Next card, who can still
                                    play, the end and its results, abandoned games, the state pages see
  server/scoring.ts                 Points by rarity, family bonuses and the ranking (pure functions)
  server/auction.ts                 A turn's auction: opening it, offers, closing with the sale (which may end
                                    the game), the state pages see. Every function takes the time as an argument
  server/moderation.ts              Room master tools: hand over, mute, unmute, ban, unban
  server/mute.ts                    5-minute mutes (Redis keys that expire)
  server/chat.ts                    Chat: store a message (10 per 10 seconds) and load the last 50
  server/grace.ts                   2-minute grace deadlines (a Redis sorted set)
  server/room-code.ts               Generates room codes (crypto.randomInt)
  server/actions/rooms.ts           Server Actions the pages call: create, join, leave
public/items/                       The items' card pictures (<item id>.webp), drawn from the sharp-tcg project
drizzle/                            SQL migrations, generated from the schema. 0005_seed_items.sql inserts the 34 items;
                                    0006_full_game.sql adds games, game_players and the items' points
docs/intent.MD                      What we're building and why
docs/roadmap.md                     Milestones and their order
docs/specs/                         One folder per spec: spec, plan, checklist and any clarifications
docs/design-guidelines.md           The look (Candy pop): colors, type, components, accessibility
```

## How the pieces connect

- `next dev` and `next start` can't host a WebSocket server, and Vercel's functions can't keep connections open. So `server.ts` runs Next.js and Socket.IO on the same HTTP server, and the browser connects to the same address it loaded the page from. That way the session cookie comes along.
- When a socket connects, the server asks Auth.js (`/api/auth/session`) whose cookie it carries and stores the player on `socket.data.user`. Pages and sockets share one answer to "who is this?". The check passes on the handshake's `x-forwarded-proto` and `x-forwarded-host`: over HTTPS (a tunnel or a proxy) Auth.js names its cookie `__Secure-…`, and it only looks for that name when it knows the page came over HTTPS.
- Socket.IO listens on `/socket.io/`. Next.js only handles WebSocket requests that match one of its routes, so don't add a page that matches that path, such as a catch-all route at the root.
- Next.js bundles Server Actions and route handlers apart from `server.ts`, so importing the Socket.IO server would give them a second, empty copy. `server.ts` stores it on `globalThis` instead, and server code gets it with `getIo()` from `src/server/io.ts`. The database and Redis clients are kept on `globalThis` the same way, so reloads don't open new connections.
- Presence: a player is online while one of their sockets has sent `room:enter` and sits in the room's Socket.IO room. When their last socket drops, the seat is held for 2 minutes: the deadline goes into a Redis sorted set, and `server.ts` checks it every 5 seconds and frees expired seats. On start it gives every open seat a deadline it doesn't already have, because a restart skips the disconnect handlers.
- Chat: `chat:send` stores the message and answers the sending tab with it; every other tab in the room gets it as `chat:message`. Pages order messages by `id`, the server's order, never by arrival. The rate limit is a Redis sorted set of each player's sends in the last 10 seconds, checked and updated in one Lua script, so two tabs can't slip past it together.
- Room master tools: `room:transfer`, `room:mute`, `room:unmute`, `room:ban` and `room:unban` each send `{ userId }` and get `{ ok }` or an error back. Every tool locks the room's row (the same lock joining and leaving take), checks from the database that the caller is the room master, and only then checks the target, so a forged event from any page gets `not_master`. On success the whole room gets `room:members`, which carries `{ members, bans }`. When the room master's seat frees, `leaveRoom` gives the role to the player seated longest, in the same transaction. Mutes are Redis keys (`mute:<roomId>:<userId>`) that expire after 5 minutes, and `chat:send` checks them before the rate limit. Bans are rows in `room_bans`, checked when a player takes a seat.
- Games: the `games` row with `status = 'running'` is the truth, and a partial unique index allows one per room. Redis holds only what changes by the second: the running auction and the break.
  - **Start.** `game:start` is for the room master, with 2 or more players seated. It locks the room's row, inserts the game, gives every seated player a `game_players` row with $800, and starts turn 1, all in one transaction. Money, cards and points belong to the game, so a second game starts fresh and every card can come up again.
  - **A turn** picks a card unsold in this game that an active player can pay, and marks an active player who can pay it: at random on the first turn, then in seat order after the last marked player. A player is **active** while they're in the game, hold a seat, aren't banned, have fewer than 4 cards and can pay the cheapest unsold card. One query (`activePlayers`) decides it for the mark, offers, the member list and the end.
  - **The break.** After a sale, the room goes into the sorted set `turn-starts`, scored by when the next turn starts (30 seconds later), in the same Lua step that removes the auction. `game:next` (Next card, room master only) and the game sweep both claim the entry with `ZREM`, and only the caller that removed it starts the turn, so two presses or a press racing the sweep start one turn. When the server starts, it gives every running game with neither an auction nor a break a break that ends at once.
  - **The end.** When fewer than 2 players are active, the game ends: inside the sale's transaction, or when a leave or a ban happens during a break. A leave during an auction waits for the sale. `endGame` marks the game finished (only if it's still running, so it ends once) and writes each player's points and place to `game_players`. Points are each card's rarity points (`items.points`) plus family bonuses, computed by `scoring.ts`. A tie on points goes to more money, and a full tie shares the place. Banned players aren't ranked. When the last seat frees during an auction, the room closes and the game is saved as `abandoned`, with no results.
  - **What pages see.** `game:state` carries no game, the running game (turn, cards left, and the break's end with the server's time) or the last game's results. Each member in `room:members` carries the game's `money`, `points`, cards per `families` and a `status` (`playing`, `done`, `out`, `watching`), all null with no game. Every change broadcasts `game:state`, `auction:state` and `room:members`, in that order, and the `room:enter` snapshot carries all three.
- Auctions (one per turn):
  - **Opening.** The turn start writes the auction to the Redis hash `auction:<roomId>` with a Lua script that refuses if one already exists, and the room goes into the sorted set `auction-ends`, scored by when its countdown ends. The auction starts with no offer.
  - **Offers.** `auction:bid` checks that the bidder is active and reads their game money from PostgreSQL. Then one Lua script checks the auction, the end time, the highest bidder and the amount, and writes the offer and the new end time. So two offers at the same moment apply one after the other.
  - **Closing.** `server.ts` runs the game sweep every 250 ms, in place of a timer per auction or break. It claims each overdue auction with a Lua script that checks the end time and marks it closing, so a late offer can't slip in. Then one transaction inserts the sale, takes the price from the buyer's game money and runs the end rule. The sale's key is the auction's id, so a repeat records nothing. The buyer is the highest bidder, or the marked player at the starting price if nobody offered. Only after the commit does the auction leave Redis, so a restart in between closes it again, safely. When the last seat frees and the room closes, its auction and break leave Redis without a sale.
  - **The countdowns on the pages.** `auction:state` and `game:state` carry the end time and the server's time `serverNow`. Pages use the gap between the server's clock and their own, so a wrong clock still shows the right seconds.
- Calls (camera and microphone): every seated member with the room page open is in the call, in a WebRTC mesh where each page connects directly to every other page. Video and audio never pass through the server.
  - **The call tab.** A player may have the room open in several tabs, but one tab holds their call. Each page makes a random `callId` when it loads and sends it with `room:enter`, plus `fresh: true` on its first entry. `server/call.ts` gives the call to a fresh tab, to the tab that already holds it (a reconnect: same `callId`, new socket) or to any tab once the holder's socket is gone. A tab that loses the call gets `call:moved`, stops its camera and microphone, and offers **Use the call here** (`call:here`). Each member in `room:members` carries `call`: null, or `{ id, camera, mic }`, where `id` is the call tab's `callId`. Pages show a camera from `call.camera`, never from the media they receive. This state lives in memory, not Redis: after a restart every page enters again and reports its camera and microphone with `call:media`.
  - **Connecting.** Two pages connect when both members have a `call`. The setup messages (an offer, an answer and address candidates) go through `call:signal`. The server relays one only from a call tab to a call tab in the same room, checks its shape and size with Zod, and sets `from` itself, so nobody can pose as another tab. A signal that fails a check is dropped without a reply. Each browser learns its public address from the STUN server in `ICE_SERVERS` at the top of `call-mesh.ts`, and the media then flows directly between the browsers.
  - **Negotiation.** `call-mesh.ts` follows MDN's "perfect negotiation". In each pair the smaller `callId` is the impolite side: it adds one audio and one video transceiver and makes the offer. The polite side answers on the offer's own transceivers, so one offer and one answer carry both directions. Turning a device on or off only swaps the track on its sender (`replaceTrack`), with no new offer, and stopping the track releases the device.
  - **Lost signals and failed connections.** A signal sent while the other tab's socket is being replaced is dropped, and nothing resends it. So while a connection isn't up, the impolite side rolls back any pending offer and calls `restartIce()`, which sends a fresh offer: after 3 seconds if nothing has moved, else after 8, doubling up to 30 seconds, until it connects or the member leaves. After 8 seconds without a connection the tile shows "Can't connect to their video and sound". A network that blocks direct connections needs a TURN server, which isn't set up.
  - **Drops.** When the call tab's socket disconnects, the server clears its `call` and tells the room. Other pages keep their connection to a member who is still seated for 10 seconds, so a reconnect or a dev server restart doesn't cut the video. They close it at once when the member leaves the list.
  - **Mute.** `call:media` with `mic: true` gets `muted` during a mute, and a mute turns the player's `mic` off before its `room:members` goes out. Every other page also silences a muted member's audio itself, whatever that page sends.
  - **Sound and the speaking ring.** Each peer's sound plays in its own `Audio` element. If the browser blocks playing, the panel shows **Turn on sound**. `levels.ts` runs one `AudioContext` per page, with an `AnalyserNode` per audio track (the page's own included) read 10 times a second. The ring turns on above a set level and holds for 400 ms.
- Tests use Redis database 1, so the dev server's sweeps can't touch their entries, and the test setup empties it before each run so entries left by earlier runs don't pile up.
- `server.ts` reads `.env` before anything else loads, so code it imports can use `DATABASE_URL` and `REDIS_URL` right away. Keep those variables in `.env`, not `.env.local`.

## Deploying

Use a host that keeps a Node process running (Railway, Fly.io, Render or a VPS). Vercel won't work, because it can't keep WebSocket connections open. Build with `npm run build`, run `npm run db:migrate`, then start with `npm start`.

Set `DATABASE_URL`, `REDIS_URL`, `AUTH_SECRET` and `AUTH_URL` (your public `https://` address). Behind a proxy Auth.js needs `AUTH_URL`, and it also makes the socket check look for the secure session cookie. The camera and microphone need that `https://` address too. Calls use STUN only, so players on networks that block direct connections can't connect until a TURN server is added to `ICE_SERVERS`.
