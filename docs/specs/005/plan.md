# Plan 005: Auction master in the chat

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/auction-master-in-chat` |

## Context

Spec 005 adds an auction master built with Claude.
- During an auction, the server asks Claude what each active player's chat message meant: an offer (with its amount), not an offer, or unclear.
- The server checks an offer with the bid box's rules at the message's arrival time, in arrival order.
- The auction master posts fixed lines in the chat, in Spanish or English.
- The room master can cancel an offer read from the chat.
- An eval set measures missed and invented offers before any of this runs in a game.

Today the chat is plain chat and offers come only from the bid box and `/bid`. The work grows in three steps that each run on their own:
1. **The reader and the eval:** one function reads a message with Claude, and `npm run eval` measures it. Nothing in the game changes yet.
2. **Offers from the chat:** the server reads messages during auctions and applies offers in arrival order. The auction master answers in the chat.
3. **Turn and sale lines, and undo:** the auction master opens and closes turns in the chat, and the room master gets **Cancel last offer**.

The backend developer goes first in each step. The database expert writes the one migration in step 2, and the frontend developer joins in steps 2 and 3. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Where the code lives | `src/server/auction-master.ts` reads one message: it builds the prompt, calls Claude and checks the answer. It takes the message, the auction's state and an abort signal, and returns a reading or a failure, with the tokens and the time. `src/server/offer-queue.ts` keeps each room's arrival order. `src/server/lines.ts` writes the lines, as a pure function of the event and the language. The eval lives in `evals/auction-master/`, owned by the backend developer | The reader is called the same way by the game and by the eval, so the eval measures what players get. Lines and the queue are tested apart from Claude. |
| Claude settings | The backend developer follows the claude-api skill for every SDK call. The settings are:<br>• `claude-opus-5-5` at effort `low`;<br>• structured outputs with a Zod schema for the reading;<br>• `fallbacks: "default"`;<br>• `maxRetries: 0`, and a timeout of what's left of the 3 seconds;<br>• a cached system prompt (instructions, rules and worked examples), with the auction's state and the message in the user turn.<br>The eval settles `max_tokens`, since thinking can't be turned off on this model | The spec's choices. The skill keeps SDK names from being guessed. |
| The switch | With `AUCTION_MASTER=on`, the server creates the Claude client when it starts. If that fails, because no credentials are found, it logs one line and stays off. When off, nothing changes from today: no reads and no lines. `.env.example` gains `AUCTION_MASTER` and a commented `ANTHROPIC_API_KEY` | AC-10. A server without credentials still starts. |
| Arrival order | In memory, per room. The `chat:send` and `auction:bid` handlers note their entry before their first `await`, with `Date.now()` as the arrival time. The room comes from the socket's room channel. An entry that turns out not to be readable (no auction, not an active player, a refused message) drops out at once. Reads run in parallel. Offers apply only from the front of the queue. A read not done by its arrival plus 3 seconds is aborted and counts as failed. Only used while the auction master is on | Noting the entry before any `await` makes the arrival time exact. The spec explains why memory and not Redis. |
| Holding the sale | The sweep passes the oldest pending arrival to `closeAuction`. Its Lua claim step refuses to close while that arrival is before the countdown's end. Pending reads are bounded by their 3 seconds, so the hold is too. `auctionState` reports `reading: true` while the countdown has ended and an earlier read is pending. The sweep broadcasts `auction:state` once when a hold starts | The end time is compared inside the same Lua step that marks the auction closing, so the hold and a new offer can't interleave. |
| Two clocks for an offer | `placeBid` and its Lua step take the arrival time for the on-time check and the current time for the restarted countdown. A bid box offer uses the same time for both, as today | The spec's rule: on time by arrival, 10 seconds from acceptance. |
| Undo | The auction hash gains `offerFrom`, and each accepted offer pushes the one it replaces onto a Redis list next to the hash. A new Lua step for `auction:cancel` refuses unless the current offer came from the chat. It pops the list (or clears the offer when the list is empty) and restarts the countdown. The room master check runs first, from the database, under the room's lock. Closing and dropping an auction delete the list | The same Redis-and-Lua pattern as offers, so a cancel and an offer can't interleave. |
| Lines | Stored in `messages` with a null `user_id`, through one helper that inserts and broadcasts `chat:message` to the whole room. Mute and the rate limit don't apply. The room's language is kept in memory and set by each reading. After a restart, lines are in English until the next reading. The "can't read offers" line posts once per auction, tracked in memory | One place posts lines, and a reload shows them because they're messages. Losing the language on a restart costs one English line. |
| What Claude sees | The cached system prompt, then a user turn with:<br>• the item and its starting price;<br>• the current offer and its bidder;<br>• each active player's money;<br>• the author's name;<br>• the room's last 10 messages;<br>• the message to read, inside tags that mark it as data.<br>The schema has no field for a bidder | Fresh state each time (the spec), and nothing Claude answers can name another player. |
| Logs | Each reading writes a `readings` row and logs one line with its tokens, cache reads and time. When a game ends, the server logs the game's totals, summed from `readings` after the commit | AC-14, and misread messages are easy to find and turn into eval cases. |
| Tests without Claude | Vitest tests pass a fake reader to the queue and the handlers. No test in the gates calls Claude, and no end-to-end test covers the auction master: the e2e dev server runs with it off. The pages' new parts are checked by hand in phase 6 | Calls to Claude cost money and depend on its speed, so the gates stay free and steady. |
| The eval | The cases live in `evals/auction-master/cases.json`, each with its context and expected reading. `npm run eval` runs `evals/auction-master/run.ts` with the game's reader, a few cases at a time. It prints invented offers, wrong amounts, missed offers (expected-unclear read as an offer counts as invented), the time per read (median, 90th percentile), cache reads and the cost. It exits non-zero when the bar isn't met. You review the cases before the first run | The spec's bar. A run costs money, so it's run by hand, and you approve it. |

## Phase 0: Prerequisites

- **User:** merge spec 004 into `main` and create `feature/auction-master-in-chat` from it. Done already.
- **User:** give the server Claude credentials: `ant auth login` (a Claude Console account), or `ANTHROPIC_API_KEY` in `.env`. If Claude Code warns that its own `/login` is expiring, run `/login` first, so Claude Code doesn't switch to this sign-in.
- **Lead:** set the spec to `In progress`.
- **Backend developer:** install `@anthropic-ai/sdk`.
- **QA:** run the gates on the new branch, with the new package.

**Done when:** the gates pass on the new branch.

## Phase 1: The reader and the eval

Claude reads a message on its own. Nothing in the game changes yet.

- **Backend developer** (tests first):
  - `src/server/auction-master.ts`: the prompt with the rules and worked examples, the reading schema, the call with the settings above, the second schema check, and every failure (a timeout, an API error, a refusal, a bad shape) turned into a failed read.
  - Tests with the SDK mocked:
    - a reading is returned with its tokens;
    - each failure is a failed read;
    - an answer outside the schema fails;
    - the abort signal stops the request.
  - `evals/auction-master/cases.json`: at least 80 cases, about half Spanish, covering every group in the spec's eval section.
  - `evals/auction-master/run.ts` and `npm run eval`.
- **User:** review the cases, then approve a run.
- **Backend developer:** run the eval. If it misses the bar, fix the prompt and run again, with your approval for each run.

**Done when:** AC-13 passes: the eval meets the bar. The timing is reported, and if more than 1 read in 10 takes over 3 seconds, you decide what to do before phase 2.

## Phase 2: Offers from the chat

The server reads active players' messages during auctions, applies offers in arrival order, and answers in the chat.

- **Database expert:** one migration that makes `messages.user_id` nullable and adds `readings`, applied to the development and test databases.
- **Backend developer** (tests first):
  - The contract: `from` on `ChatMessage` (with a nullable `userId`), and `offerFrom` and `reading` on a running `auction:state`.
  - `lastMessages` keeps the auction master's lines.
  - The switch, the per-room queue, the hold on the sale, and `placeBid` with two clocks. `offerFrom` is set by every offer.
  - The handlers:
    - `chat:send` notes the arrival, then reads the message when it's readable.
    - `auction:bid` waits its turn.
    - Verdicts post the accepted, refused, unclear and "can't read" lines.
    - Every read writes its `readings` row and its log line, and a finished game logs its totals.
  - Tests with a fake reader:
    - each reading's outcome and line;
    - a message that's not read (break, watcher, done player, switched off);
    - two reads answered out of order apply in arrival order;
    - a bid box offer waits behind a read;
    - a read in the last second holds the sale, then restarts the countdown;
    - a read past 3 seconds is skipped and the offers behind it go on;
    - the "can't read" line posts once per auction;
    - an offer is always the author's.
- **Frontend developer:**
  - Auction master lines in the chat: their own color, the gavel icon and the name "Auction master" as text, inside the existing live region.
  - "Reading the last messages…" in the game panel while `reading` is true.
  - 360px with long lines.

**Done when:** AC-01 to AC-08, AC-10, AC-12 and AC-14 pass by hand.

## Phase 3: Turn and sale lines, and undo

- **Backend developer** (tests first):
  - The turn and sale lines, in the room's language.
  - `auction:cancel` in the contract, the offer list, the cancel Lua step, the room master check, and the cancel line (with "No offers now" when the list is empty).
  - Tests:
    - each cancel error;
    - a cancel walks back one offer at a time while the current one came from the chat;
    - a cancel with no earlier offer;
    - a cancel restarts the countdown;
    - a cancel and an offer at the same moment;
    - the list goes when the auction closes;
    - turn and sale lines in each language.
- **Frontend developer:**
  - **Cancel last offer** next to the current offer, for the room master only, while `offerFrom` is `chat`. One press, no dialog, with an error line if the server refuses.
  - Keyboard use and visible focus for it, and 360px for the game panel with the button.

**Done when:** AC-09, AC-11 and AC-15 pass by hand.

## Phase 4: Documentation

The lead does this phase, a piece at a time as phases finish.

- README:
  - the auction master and its switch;
  - the credentials;
  - `npm run eval`;
  - the new files and the `readings` table;
  - how a chat message becomes an offer, in "How the pieces connect".
- The spec and this plan: record anything the build changed.
- Roadmap: milestone 5's status.

## Phase 5: Quality gates

QA runs every gate at the end of each phase, and once more over the whole branch:

| Gate | Command |
| --- | --- |
| Lint | `npm run lint` |
| Types | `npx tsc --noEmit` |
| Unit and integration tests | `npm test` |
| Build | `npm run build` |
| End-to-end tests | `npm run test:e2e -- --workers=2` (with the dev server running and answering, the auction master off) |

Failures go to the owner of the failing file. `npm run eval` isn't a gate: it costs money, and it runs by hand when the prompt, the model or the settings change.

## Phase 6: Manual acceptance

You check AC-01 to AC-15 from the spec, by hand, with three players in separate browsers or private windows, and the dev server started with `AUCTION_MASTER=on`. No agent runs this phase.
- Each message read costs about half a cent to a cent.
- AC-07 needs an offer typed in the countdown's last second.
- AC-10 needs a restart with `AUCTION_MASTER` unset, and one with a wrong `ANTHROPIC_API_KEY`.
- AC-13 is the eval run from phase 1, or a fresh run if the prompt changed since.
- AC-14 reads the server log.
- AC-15 needs a keyboard and the browser's device toolbar.

## Who works when

```mermaid
flowchart LR
  P0[Phase 0<br>Prerequisites] --> P1[Phase 1<br>The reader and the eval]
  P1 --> P2[Phase 2<br>Offers from the chat]
  P2 --> P3[Phase 3<br>Lines and undo]
  P3 --> P5[Phase 5<br>Final gates]
  P5 --> P6[Phase 6<br>Manual acceptance]
```

Phase 1 is the backend developer's alone. In phase 2 the database expert goes first with the migration. In phases 2 and 3 the backend developer writes the event contract first and tells the frontend developer its shape. Then the backend developer writes the tests and the rules, while the frontend developer builds the screens against the contract. Each phase stops for your approval before the next one starts.
