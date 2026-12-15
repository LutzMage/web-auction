# Intent: Web Auction

A multiplayer auction game, built to learn real-time web development, Next.js, and how to make an AI model a dependable part of a live system.

## Why this project exists

It started from this request:

> "I want to practice web sockets, or Real Time in general. Can you give me 3-5 applications of real time, so I can implement them? I want to also study Next, give me real ideas and how to use Next and technologies that work in that environment"

Five ideas came back: a chat with rooms, live notifications with SSE, a collaborative whiteboard, a multiplayer quiz, and a live auction. This project takes the live auction and turns it into a game. That way it also covers the hard parts of the chat (rooms, presence, reconnecting) and of the quiz (the server runs the game and the clock), plus camera and microphone over WebRTC. The auctions are run by an AI **auction master** built on a local model, which adds one more topic: putting a language model inside a real-time system without letting it bend the rules.

It is a study project with no commercial value. No real money is involved, and copyright or licensing of placeholder content (item names, images) is not a concern.

## The game

### Rooms and roles

- Any signed-in player can create a room. The creator becomes the **room master**.
- Every room has a short **code**. Other players join by typing it.
- The room master can **mute** and **ban** players.
- Each room has a **text chat**, and every player can turn their **camera and microphone** on or off.
- The **auction master**, an AI agent, runs every auction. It listens to what players say, reads the chat, and decides which messages are offers. See [The auction master](#the-auction-master).

### Rules

1. Every player starts with **$500**.
2. The game runs in **turns**. Each turn one item goes up for auction, and one player is **marked**. The auction master announces both.
3. The marked player must open the auction by paying a **minimum** price for the item.
4. The other players make offers out loud or in the chat, and the auction master works out which messages are offers. An offer only counts if it is **higher** than the current offer, starting with the marked player's.
5. Every new or raised offer restarts a **10-second** countdown. When it reaches zero, the highest offer wins: that player pays and takes the item.
6. Every item is worth **points**.
7. The game ends when every player has either **completed a collection of 4 items** or **run out of money**.
8. The player with the **most points** wins.

### What the server guarantees

The server is the referee. Clients only send requests, and the server decides.

- It checks every client message: its shape with Zod, then the game rules.
- It accepts an offer only if the bidder is an active player in the room, the amount beats the current offer, the bidder can pay it, and the offer arrived before the countdown ended. When two offers arrive at the same moment, exactly one of them wins.
- It owns the clock. An offer that arrives after the countdown ends is rejected, whatever the player's own clock showed.
- It handles offers in the order they arrived, even when the auction master finishes reading them in a different order. A sale can't close while messages that arrived in time are still being read.
- Nothing a player writes or says can change the rules, anyone's money, or who said what. The auction master only reports what it understood, and the server checks it.
- It enforces moderation: chat from muted players is dropped, and banned players can't rejoin the room.
- A player who reloads the page or drops for a moment gets the same seat back, with the same money and items.

## The auction master

The auction master runs every auction the way a human auctioneer would. It announces each item and the marked player, follows what players say and write, recognizes offers and raises, says whether each one counts, reminds everyone of the clock, and closes the sale. It is a language model that [Strata](https://github.com/Niko1221/Strata) runs on the developer's PC, and our server reaches it through a Cloudflare tunnel.

### Who decides what

The work is split so that a misunderstanding can't break the game:

- **The auction master decides what a player meant**: whether a message is an offer, and for how much. That takes language understanding: "one fifty", "make it 200", "twenty more", "doscientos", "I'd never pay 300, haha", or the question "150?".
- **The server decides whether the offer is allowed**: the bidder is active, the amount beats the current offer, they can pay it, and it arrived in time. These are exact checks on numbers and time, so they live in code, where they can be tested and nobody can talk them out of anything.
- **The auction master announces the verdict.** The server sends back its answer and the reason, so the auction master always knows whether a raise was valid and why: "Ana, $150 is in. 10 seconds!" or "Bruno, that's more than you have."

### How a message is handled

1. A player writes in the chat, or speaks with the microphone on. Speech is turned into text in the speaker's own browser, because voice travels directly between players (WebRTC) and never passes through our server. The text then goes to the server, so the server knows who said it and when it arrived.
2. The server records the arrival time and sends the message to the model along with the rules, the current item, the current offer and who made it, every player's money, the time left, and the last few messages. The recent messages are what turn "twenty more" into an amount.
3. The model answers in a fixed format: an offer, not an offer, or unclear, plus the amount.
4. The server checks an offer against the rules and the clock, using the time the message arrived, not the time the model answered. If the offer is accepted, the server updates the auction and restarts the countdown.
5. Everyone gets the verdict at once as a short system message, and the auction master's own line follows.

### Technical choices

- **A local model, served by Strata on the developer's PC.** Reads cost no money and need no account. Strata serves an OpenAI-style API on the PC, only to requests with its API key, and `cloudflared` opens a Cloudflare tunnel to it.
- **One request per message**, sent from our server. The tunnel's address and the key stay in the server's `.env` and never reach the browser.
- **Model: Inkling-2-Mini, in its SQ-10 build (10.5 GB), with thinking turned off.** On the PC's RTX 3060 (12 GB) and 16 GB of memory, it runs from the card and memory with nothing read from the SSD. The bigger SQ-20 streamed a third of itself from the SSD and wrote about a token a second. Each judgment is short, and speed matters with a 10-second clock. If it reads offers badly, SQ-15 or Qwen4-35B-A3B in Strata's 12 GB pack is next. The eval decides.
- **An exact JSON shape** for every answer, checked with Zod, so the server never has to interpret free text.
- **A fixed prompt prefix**: the rules and instructions are identical in every request and come first, so Strata reuses them and later reads are faster.
- **The game state is sent fresh with every request** instead of living in the model's memory, so the auction master can't drift from the server.
- **Our server decides when the model is called and what happens with the answer.** That keeps the auction master fast and predictable. If it later needs to act on its own (commenting on the game, hurrying slow players), that's the time for a tool-using loop.
- **The bid box stays.** A button and `/bid 150` work without the model, so the game stays playable when the model is slow or down (the PC off or the tunnel closed), and the game loop can be built and tested before the auction master exists.

### Making sure it understands

The auction master gets an **eval set**: example messages, both typed and transcribed from speech, in Spanish and English, each with its correct reading. It includes the tricky cases: relative raises, jokes, questions, numbers written as words, and transcription mistakes. Run it every time the prompt or the model changes, and track two numbers separately: missed offers and invented offers. An invented offer is the worse mistake, because it can make a player pay for an item they never bid on.

### Open questions about the auction master

| Question | Suggested default |
| --- | --- |
| Does it speak out loud, or only write? | It writes in the chat. Each browser can read its lines aloud with the built-in speech synthesis, and each player can switch that off |
| Which speech-to-text? | The browser's built-in speech recognition. It's free, but not every browser has it |
| When is a spoken offer on time? | When the player started speaking before the countdown ended. The browser reports the start right away, and the text can arrive a second or two later |
| What happens with a message it can't make sense of? | It doesn't count as an offer, and the auction master asks the player to say it again or type it |
| How is a misread offer undone? | The room master can cancel the last accepted offer, and the previous offer becomes the current one again |
| Which languages do players use? | Spanish and English. The auction master answers in the language of the message |
| How much load may a game put on the PC? | Log the tokens and time of every read, play a few test games, then cap the reads per game if needed |

## What each part teaches

| Topic | Where it shows up |
| --- | --- |
| WebSockets with Socket.IO: rooms, broadcasts, acknowledgements, reconnecting | Room chat, who's online, every game event |
| A game loop run by the server | Turns, the marked player, the countdown that restarts on each raise, rejecting late offers |
| Race conditions | Two offers at the same moment; offers the auction master reads out of order; selling an item exactly once (a database transaction or row lock) |
| WebRTC | Camera and microphone; signaling over Socket.IO; STUN and TURN servers |
| Next.js App Router | Layouts, Server Components, Server Actions (create a room), Route Handlers |
| `useOptimistic` | Showing your offer right away, and rolling it back if the server rejects it |
| Cache Components | `use cache`, `cacheTag` and `updateTag` for results and history pages |
| Auth.js | One session for pages, Server Actions and socket connections |
| PostgreSQL + Drizzle | Schema, migrations, transactions: users, rooms, bans, items, results |
| Redis | Live game state, atomic updates, rate limits |
| Zod | Validating every message and form a client sends, and every answer the auction master returns |
| Local models (Strata) | The auction master: prompts, exact JSON answers from a small model, prompt prefix reuse, a model server reached through a Cloudflare tunnel, slow or failed requests |
| Evals | Measuring how well the auction master reads offers, before and after every change |
| Speech in the browser | Speech recognition for spoken offers, speech synthesis for the auction master's voice |

## Decisions so far

- **One Node process runs Next.js and Socket.IO** (`server.ts`). Vercel's serverless functions can't keep WebSocket connections open, so the app deploys to a host that runs a long-lived process (Railway, Fly.io, Render or a VPS).
- **Sockets reuse the page session.** When a socket connects, the server asks Auth.js whose session cookie it carries. No second login system.
- **Guest sign-in.** A player only picks a nickname, so friends can join without creating accounts, and you can test several players at once with private browser windows. Known limit: a banned guest can come back as a new guest. If bans need to stick, add a GitHub or Discord login.
- **Camera and microphone run as a WebRTC mesh**: every player connects directly to every other player, and Socket.IO relays the setup messages. This works well up to about 6 players. During development a public STUN server is enough. Players on strict networks will need a TURN server later.
- **PostgreSQL keeps permanent records, and Redis keeps the live game state.** With the state in Redis, restarting the server doesn't wipe a running game. In development the server restarts every time you save server code.
- **The auction master is a local model, called by our server.** Strata runs it on the developer's PC, behind a Cloudflare tunnel. The model works out what players meant, and the server checks the rules. Details in [The auction master](#the-auction-master).

## Open questions

The answers change the game loop, so settle them before writing it. Each one has a suggested default. Questions about the auction master itself are in [its own section](#open-questions-about-the-auction-master).

| Question | Suggested default |
| --- | --- |
| How is the marked player chosen each turn? | Take turns in the order players joined |
| How much is the forced minimum? | Each item has its own starting price |
| What if the marked player can't pay the minimum? | Skip them for that turn |
| Can the marked player raise again after being outbid? | Yes |
| What is the smallest raise? | $1 above the current offer |
| What makes "a collection of 4 items"? | Items belong to sets, and owning all 4 items of one set completes it |
| Does a player who completes a collection keep bidding? | No, they are done and watch the rest |
| When is a player out of money? | When they can't pay any item's minimum price |
| What if the items run out first? | The game ends and the most points wins |
| What if only one player is still active? | The game ends |
| Can players see each other's money? | Yes, as in most board games. It also lets the auction master explain a rejected offer to everyone |
| How is a tie broken? | Whoever has more money left wins |
| What does mute block? | Chat and microphone. Muted players can still make offers with the bid box |
| What happens to a player banned mid-game? | They leave the game, and their money and items leave with them |
| What if the room master leaves? | The player who has been in the room longest becomes room master |
| Can people join a game already running? | They watch until the next game |
| How many players fit in a room? | 6, the comfortable limit for a WebRTC mesh |

## Out of scope

- Real money, payments or monetization.
- A public list of rooms or matchmaking. Rooms are joined by code.
- Running more than one server process. Game timers live in a single process.
- Native mobile apps.
- Training or fine-tuning a model. The auction master uses an open model as it is, steered by its instructions and checked with the eval set.

## Suggested build order

1. **Lobby**: create a room, join by code, see who's online, chat.
2. **Room master tools**: mute, ban, hand over the room master role.
3. **Game loop with the bid box**: turns, the marked player, offers, the countdown, collections, scores, the end of the game.
4. **Auction master in the chat**: reading offers from chat messages, announcing verdicts, and the eval set.
5. **Camera and microphone.**
6. **Auction master on voice**: speech to text, the on-time rule for spoken offers, and optionally reading its lines aloud.
7. **Results and history pages**, with caching and revalidation.
