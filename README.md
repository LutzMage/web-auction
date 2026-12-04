# Web Auction

A multiplayer auction game for learning real-time web development with Next.js. Players join a room by code, chat, turn on camera and microphone, and bid against a 10-second clock. The rules, goals and open questions are in [docs/intent.MD](docs/intent.MD).

## Stack

| Piece | Role |
| --- | --- |
| [Next.js 16](https://nextjs.org) (App Router, Cache Components) + TypeScript + Tailwind CSS 4 | Pages, Server Components, Server Actions |
| [Socket.IO](https://socket.io) | Real-time events, served by the custom server in `server.ts` |
| WebRTC (built into browsers) | Camera and microphone, with Socket.IO relaying the setup messages (not built yet) |
| [Auth.js v5](https://authjs.dev) | Guest sign-in with a nickname |
| PostgreSQL + [Drizzle ORM](https://orm.drizzle.team) | Permanent data and migrations |
| Redis + [ioredis](https://github.com/redis/ioredis) | Seat grace deadlines, rate limits, mutes and the running auctions |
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

Open http://localhost:3000 and sign in as a guest. "Real-time server: connected" means the browser reached Socket.IO with your session. Use a private window to sign in as a second player.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts Next.js and Socket.IO in development. Pages hot-reload; changes to `server.ts` or anything it imports restart the server |
| `npm run build` | Production build |
| `npm start` | Runs the production build |
| `npm run lint` | ESLint |
| `npm test` | Unit and integration tests (Vitest) against `auction_test`, migrated first |
| `npm run test:e2e` | End-to-end tests (Playwright) against the dev server at http://localhost:3000. Start `npm run dev` first. Tests tagged `@slow` wait in real time (a 5-minute mute, a 2-minute grace); skip them with `npm run test:e2e -- --grep-invert @slow`. The auction tests wait out real 10-second countdowns. On a PC with little memory, add `--workers=2` |
| `npm run db:generate` | Writes a SQL migration to `drizzle/` from the tables in `src/db/schema.ts` |
| `npm run db:migrate` | Applies migrations that haven't run yet |

## Layout

```
server.ts                           Next.js and Socket.IO on one port; checks who each socket belongs to
vitest.config.mts                   Unit and integration tests; points them at the test database
playwright.config.ts                End-to-end tests
e2e/                                End-to-end tests (*.spec.ts)
src/
  app/
    api/auth/[...nextauth]/route.ts Auth.js endpoints
    page.tsx                        Home: sign-in, create a room, join with a code, your current seat
    rooms/[code]/                   Room page: code, join and leave. room-live.tsx owns the socket;
                                    member-list.tsx and chat-panel.tsx show what it receives;
                                    manage-menu.tsx and confirm-dialog.tsx hold the room master tools;
                                    auction-panel.tsx shows the auction and the bid box, and
                                    bid-reason.ts turns refused offers into text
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
  server/presence.ts                Socket events (room:enter, chat:send, the room master tools, auction:start,
                                    auction:bid), online and away, broadcasts, the grace and auction sweeps
  server/auction.ts                 Auctions: start (item and mark), offers, closing with the sale, the state
                                    pages see. Every function takes the time as an argument
  server/moderation.ts              Room master tools: hand over, mute, unmute, ban, unban
  server/mute.ts                    5-minute mutes (Redis keys that expire)
  server/chat.ts                    Chat: store a message (10 per 10 seconds) and load the last 50
  server/grace.ts                   2-minute grace deadlines (a Redis sorted set)
  server/room-code.ts               Generates room codes (crypto.randomInt)
  server/actions/rooms.ts           Server Actions the pages call: create, join, leave
public/items/                       The items' card pictures (<item id>.webp), drawn from the sharp-tcg project
drizzle/                            SQL migrations, generated from the schema. 0005_seed_items.sql inserts the 34 items
docs/intent.MD                      What we're building and why
docs/roadmap.md                     Milestones and their order
docs/specs/                         One folder per spec: spec, plan, checklist and any clarifications
docs/design-guidelines.md           The look (Candy pop): colors, type, components, accessibility
```

## How the pieces connect

- `next dev` and `next start` can't host a WebSocket server, and Vercel's functions can't keep connections open. So `server.ts` runs Next.js and Socket.IO on the same HTTP server, and the browser connects to the same address it loaded the page from. That way the session cookie comes along.
- When a socket connects, the server asks Auth.js (`/api/auth/session`) whose cookie it carries and stores the player on `socket.data.user`. Pages and sockets share one answer to "who is this?".
- Socket.IO listens on `/socket.io/`. Next.js only handles WebSocket requests that match one of its routes, so don't add a page that matches that path, such as a catch-all route at the root.
- Next.js bundles Server Actions and route handlers apart from `server.ts`, so importing the Socket.IO server would give them a second, empty copy. `server.ts` stores it on `globalThis` instead, and server code gets it with `getIo()` from `src/server/io.ts`. The database and Redis clients are kept on `globalThis` the same way, so reloads don't open new connections.
- Presence: a player is online while one of their sockets has sent `room:enter` and sits in the room's Socket.IO room. When their last socket drops, the seat is held for 2 minutes: the deadline goes into a Redis sorted set, and `server.ts` checks it every 5 seconds and frees expired seats. On start it gives every open seat a deadline it doesn't already have, because a restart skips the disconnect handlers.
- Chat: `chat:send` stores the message and answers the sending tab with it; every other tab in the room gets it as `chat:message`. Pages order messages by `id`, the server's order, never by arrival. The rate limit is a Redis sorted set of each player's sends in the last 10 seconds, checked and updated in one Lua script, so two tabs can't slip past it together.
- Room master tools: `room:transfer`, `room:mute`, `room:unmute`, `room:ban` and `room:unban` each send `{ userId }` and get `{ ok }` or an error back. Every tool locks the room's row (the same lock joining and leaving take), checks from the database that the caller is the room master, and only then checks the target, so a forged event from any page gets `not_master`. On success the whole room gets `room:members`, which carries `{ members, bans }`. When the room master's seat frees, `leaveRoom` gives the role to the player seated longest, in the same transaction. Mutes are Redis keys (`mute:<roomId>:<userId>`) that expire after 5 minutes, and `chat:send` checks them before the rate limit. Bans are rows in `room_bans`, checked when a player takes a seat.
- Money and items: a player gets a `room_wallets` row with $500 the first time they take a seat in a room, in the same transaction as the seat, and keeps it if they leave and come back. The 34 `items` come from a migration. A row in `sales` records each sold item. Each member in `room:members` and the `room:enter` snapshot carries `money` and `items`, the number of their sales in the room.
- Auctions:
  - **Start.** `auction:start` is for the room master only. It locks the room's row, picks an unsold item that someone seated can pay, and marks a player: at random the first time, then in seat order after the last sale's marked player. The auction then goes into the Redis hash `auction:<roomId>`, written by a Lua script that refuses if one already exists, and the room goes into the sorted set `auction-ends`, scored by when its countdown ends. The auction starts with no offer.
  - **Offers.** `auction:bid` reads the bidder's money from PostgreSQL. Then one Lua script checks the auction, the end time, the highest bidder and the amount, and writes the offer and the new end time. So two offers at the same moment apply one after the other.
  - **Closing.** `server.ts` runs the auction sweep every 250 ms, in place of a timer per auction. It claims each overdue auction with a Lua script that checks the end time and marks it closing, so a late offer can't slip in. Then one transaction inserts the sale and takes the price from the buyer's wallet. The sale's key is the auction's id, so a repeat records nothing. The buyer is the highest bidder, or the marked player at the starting price if nobody offered. Only after the commit does the auction leave Redis, so a restart in between closes it again, safely. Then the room gets `auction:state` and `room:members`. When the last seat frees and the room closes, its auction leaves Redis without a sale.
  - **The countdown on the pages.** `auction:state` carries `endsAt` and the server's time `serverNow`. Pages use the gap between the server's clock and their own, so a wrong clock still shows the right seconds.
- Tests use Redis database 1, so the dev server's grace and auction sweeps can't touch their entries.
- `server.ts` reads `.env` before anything else loads, so code it imports can use `DATABASE_URL` and `REDIS_URL` right away. Keep those variables in `.env`, not `.env.local`.

## Deploying

Use a host that keeps a Node process running (Railway, Fly.io, Render or a VPS). Vercel won't work, because it can't keep WebSocket connections open. Build with `npm run build`, run `npm run db:migrate`, then start with `npm start`.

Set `DATABASE_URL`, `REDIS_URL`, `AUTH_SECRET` and `AUTH_URL` (your public `https://` address). Behind a proxy Auth.js needs `AUTH_URL`, and it also makes the socket check look for the secure session cookie.
