# Plan 005: Auction master in the chat

| Spec | Checklist | Branch |
| --- | --- | --- |
| [spec.md](spec.md) | [checklist.md](checklist.md) | `feature/auction-master-in-chat` |

## Context

Spec 005 adds an auction master built on a local model: Strata runs it on your PC, and our server reaches it through a Cloudflare tunnel.
- During an auction, the server asks the model what each active player's chat message meant: an offer (with its amount), not an offer, or unclear.
- The server checks an offer with the bid box's rules at the message's arrival time, in arrival order.
- The auction master posts fixed lines in the chat, in Spanish or English.
- The room master can cancel an offer read from the chat.
- An eval set measures missed and invented offers before any of this runs in a game.

Today the chat is plain chat and offers come only from the bid box and `/bid`. The work grows in three steps that each run on their own:
1. **The reader and the eval:** one function reads a message with the model, and `npm run eval` measures it. Nothing in the game changes yet.
2. **Offers from the chat:** the server reads messages during auctions and applies offers in arrival order. The auction master answers in the chat.
3. **Turn and sale lines, and undo:** the auction master opens and closes turns in the chat, and the room master gets **Cancel last offer**.

The backend developer goes first in each step. The database expert writes the one migration in step 2, and the frontend developer joins in steps 2 and 3. QA runs the gates at the end of each phase.

Pages follow [the design guidelines](../../design-guidelines.md) (Candy pop).

## Decisions for the build

These fill in details the spec leaves to the build.

| Topic | Decision | Why |
| --- | --- | --- |
| Where the code lives | `src/server/auction-master.ts` reads one message: it builds the prompt, calls the model and checks the answer. It takes the message, the auction's state and an abort signal, and returns a reading or a failure, with the tokens and the time. `src/server/offer-queue.ts` keeps each room's arrival order. `src/server/lines.ts` writes the lines, as a pure function of the event and the language. The eval lives in `evals/auction-master/`, owned by the backend developer | The reader is called the same way by the game and by the eval, so the eval measures what players get. Lines and the queue are tested apart from the model. |
| Strata | Runs natively on Windows, where the graphics card and all 16 GB of memory are (inside WSL only about 7 GB is free). The desktop app ships the `strata` command in `<install folder>\control\bin` (here `E:\Nueva carpeta\Strata\control\bin`), but doesn't add it to PATH. You start the model in Windows PowerShell:<br>`strata launch --family inkling-2-mini --model SQ-10 --context 8k --vision off --access local --port 8080 --new-key --yes --no-tui`<br>then print its key with `strata launch --show-key` (a separate action: added to the launch, it replaces it), and open the tunnel in WSL:<br>`cloudflared tunnel --url http://localhost:8080`<br>`cloudflared` prints the address. Ctrl+C closes the tunnel, and `strata launch --stop` stops the model and frees the graphics card and memory | `--plan` doesn't show how a model is split. Strata's planner (`strata_control\inkling_fit.py`, `place`), run with this PC's numbers, puts SQ-10 on the card and in memory with nothing on the SSD, and SQ-20 a third on the SSD, which matches what its run showed. An 8K context is plenty for a prompt of a few thousand tokens. Readings use no images, so vision is off. `--access local` with a key keeps Strata on this computer, and the WSL `cloudflared` reaches it through the shared localhost (mirrored networking). `--access cloudflare` would need a second `cloudflared` installed on Windows. `--new-key` makes a new key every launch, which is no extra step, since the tunnel's address changes every launch too. |
| Model settings | Each read is one `POST {AUCTION_MASTER_URL}/v1/chat/completions` with the built-in `fetch`:<br>• the key as `Authorization: Bearer`;<br>• `model: "strata"` (Strata serves whichever model it started with);<br>• `reasoning_effort: "none"` and `temperature: 0`;<br>• `max_tokens: 60` (a reading is 25 to 27 tokens);<br>• `response_format: {type: "json_schema", json_schema: {name: "reading", strict: true, schema}}`;<br>• `strata_prefix: {messages: 1}` and `strata_checkpoint: false`, sent on every read;<br>• no retries, and `AbortSignal.timeout` at what's left of the 3 seconds;<br>• a fixed system message (instructions, rules and worked examples), with the auction's state and the message in the user message | The spec's choices and phase 0's findings below. `fetch` and Zod are already in the project, so there's no new package. You chose to send the Strata fields always, not behind a setting. |
| Warm-up | When a game starts with the auction master on, the server sends one read with the fixed system message and a short made-up message, without waiting for it. Its answer is discarded: no `readings` row and no chat line, one log line with its time and reused tokens. A failed warm-up logs one line and changes nothing. The eval sends one too before its first case, and doesn't count it | Your choice. The first read after Strata starts, or after anything else used Strata, takes 4 to 5 seconds to build the kept prefix. A game start comes before the first auction, so players' reads find it ready. |
| The switch | With `AUCTION_MASTER=on`, the server reads only when `AUCTION_MASTER_URL` and `AUCTION_MASTER_KEY` are set. Otherwise it logs one line when it starts and stays off. It doesn't call Strata when it starts: an unreachable Strata shows up as failed reads. When off, nothing changes from today: no reads and no lines. `.env.example` gains the three variables, commented, with a line on where the address and the key come from | AC-10. A server without Strata still starts. |
| Arrival order | In memory, per room. The `chat:send` and `auction:bid` handlers note their entry before their first `await`, with `Date.now()` as the arrival time. The room comes from the socket's room channel. An entry that turns out not to be readable (no auction, not an active player, a refused message) drops out at once. Reads run in parallel. Offers apply only from the front of the queue. A read not done by its arrival plus 3 seconds is aborted and counts as failed. Only used while the auction master is on | Noting the entry before any `await` makes the arrival time exact. The spec explains why memory and not Redis. |
| Holding the sale | The sweep passes the oldest pending arrival to `closeAuction`. Its Lua claim step refuses to close while that arrival is before the countdown's end. Pending reads are bounded by their 3 seconds, so the hold is too. `auctionState` reports `reading: true` while the countdown has ended and an earlier read is pending. The sweep broadcasts `auction:state` once when a hold starts | The end time is compared inside the same Lua step that marks the auction closing, so the hold and a new offer can't interleave. |
| Two clocks for an offer | `placeBid` and its Lua step take the arrival time for the on-time check and the current time for the restarted countdown. A bid box offer uses the same time for both, as today | The spec's rule: on time by arrival, 10 seconds from acceptance. |
| Undo | The auction hash gains `offerFrom`, and each accepted offer pushes the one it replaces onto a Redis list next to the hash. A new Lua step for `auction:cancel` refuses unless the current offer came from the chat. It pops the list (or clears the offer when the list is empty) and restarts the countdown. The room master check runs first, from the database, under the room's lock. Closing and dropping an auction delete the list | The same Redis-and-Lua pattern as offers, so a cancel and an offer can't interleave. |
| Lines | Stored in `messages` with a null `user_id`, through one helper that inserts and broadcasts `chat:message` to the whole room. Mute and the rate limit don't apply. The room's language is kept in memory and set by each reading. After a restart, lines are in English until the next reading. The "can't read offers" line posts once per auction, tracked in memory | One place posts lines, and a reload shows them because they're messages. Losing the language on a restart costs one English line. |
| What the model sees | The fixed system message, then a user message with:<br>• the item and its starting price;<br>• the current offer and its bidder;<br>• each active player's money;<br>• the author's name;<br>• the room's last 10 messages;<br>• the message to read, inside tags that mark it as data.<br>The schema has no field for a bidder | Fresh state each time (the spec), and nothing the model answers can name another player. |
| Logs | Each reading writes a `readings` row and logs one line with its tokens (the reused ones from `usage.prompt_tokens_details.cached_tokens`) and time. When a game ends, the server logs the game's totals, summed from `readings` after the commit | AC-14, and misread messages are easy to find and turn into eval cases. |
| Tests without the model | Vitest tests pass a fake reader to the queue and the handlers, and the reader's own tests mock `fetch`. No test in the gates calls Strata, and no end-to-end test covers the auction master: the e2e dev server runs with it off. The pages' new parts are checked by hand in phase 6 | Reads depend on your PC, Strata and the tunnel, so the gates stay steady without them. |
| The eval | The cases live in `evals/auction-master/cases.json`, each with its context and expected reading. `npm run eval` runs `evals/auction-master/run.ts` with the game's reader, one case at a time, as players' reads mostly come. It prints invented offers, wrong amounts, missed offers (expected-unclear read as an offer counts as invented), the time per read (median, 90th percentile) and the tokens. It exits non-zero when the bar isn't met. You review the cases before the first run | The spec's bar. It needs Strata running on your PC, so it's run by hand. |

### What the build changed

| Topic | What changed | Why |
| --- | --- | --- |
| Where the code lives | `src/server/chat-offers.ts` was added: the switch (`readerFromEnv`), the warm-up, `readChat` (is the message readable, the context, the read, applying it in its turn), `sayToRoom` (every line goes through it and never throws), the `readings` rows, the "can't read" line once per auction, the room's language in memory, and `logGameTotals` | It keeps the reading logic out of `presence.ts`. `auction-master.ts` only says what a message meant. |
| `readings` | Gained `failure`, the reader's reason when `result` is `failed`. `amount` became `bigint` (migration 0009) | The reader already returns a reason, and an amount like "a trillion" must still save. |
| Reused tokens | `null` when Strata doesn't report them, not 0. The eval counts a missing value as 0 in its sums and prints `?` | The spec's `cache_read_tokens` rule. |
| A failed read in the eval | Counts toward the 5% bar, as a lost offer | You approved it with the cases: a read that fails loses the offer in a game too. |
| Undo | The list `auction-offers:<roomId>` holds `[amount, bidderId, bidderName, offerFrom]` entries. A cancel is refused with `no_auction` once the countdown has ended, including the hold, and the button hides then. The cancel isn't queued behind reads: its Lua step orders it against offers | The sale is due by then. |
| Lines | A sale line is skipped when **Next card** already started the next turn. The model's last 10 messages include the auction master's lines | Avoids a sale line after the next turn's line. Lines are messages in the room. |
| The tunnel | Not used during the build: Cloudflare refused quick tunnels with a 429. `.env` points at `http://localhost:8080`, since the dev server and Strata share the PC | A tunnel is only needed when the game server runs elsewhere. |

## Phase 0: Prerequisites

- **User:** merge spec 004 into `main` and create `feature/auction-master-in-chat` from it. Done already.
- **User:** set up Strata on Windows:
  - install Strata with its Windows installer, from [its README](https://github.com/Niko1221/Strata). The installer isn't code-signed yet. Done: the desktop app is installed;
  - add Strata's `control\bin` folder to PATH, so `strata` works in a new terminal. Done;
  - check the plan: `strata launch --family inkling-2-mini --model SQ-10 --context 8k --vision off --plan`. Done: a 10.5 GB download;
  - start the model (the first start downloads it) and the tunnel with the commands in the Strata row above;
  - put the tunnel's address and Strata's key in `.env` as `AUCTION_MASTER_URL` and `AUCTION_MASTER_KEY`.
- **Lead:** set the spec to `In progress`.
- **Backend developer:** send one read through the tunnel with `curl`, and record what it shows in this plan:
  - the header the key goes in, and that a request without the key is refused;
  - that `reasoning_effort: "none"` gives an answer with no thinking;
  - whether `response_format` with a JSON schema is honored;
  - what `usage` reports, reused prompt tokens included;
  - how long the read takes.
- **QA:** run the gates on the new branch.

**Done when:** the gates pass on the new branch, and one read through the tunnel answers in the reading's shape.

### Phase 0 findings (2026-12-13)

Measured on `http://localhost:8080`, since Cloudflare refused a quick tunnel (429). SQ-10 at 8K, a system message of about 2,200 tokens with 24 worked examples, and a read of about 2,600 tokens with the schema. All 20 test readings were right.

| What | Result |
| --- | --- |
| The key | `Authorization: Bearer`. No key or a wrong key: HTTP 401, `{"error": {"type": "authentication_error", ...}}` |
| Thinking | `reasoning_effort: "none"` gives no thinking: `completion_tokens_details.reasoning_tokens` is 0, and the content is only the JSON |
| `response_format` | `json_schema` with `strict: true` is enforced, even against a prompt asking for prose or another shape. It adds about 190 prompt tokens, reused with the prefix. `json_object` allows any shape. A cut-off answer is HTTP 502 `structured_output_failed` |
| `usage` | `prompt_tokens`, `completion_tokens`, `prompt_tokens_details.cached_tokens` (reused), `completion_tokens_details.reasoning_tokens`. Strata adds a `timings` object |
| Read time without the Strata fields | about 4.0 s each, nothing reused, even with the same system message |
| Read time with `strata_prefix` | 1.3 to 1.9 s, 2,390 tokens reused. The answer itself is about 0.65 s at 38 tokens a second |
| First read that builds the prefix | 4.3 to 5.2 s. Also after any request without the field or with another prefix |
| A 3-second abort | Node's `fetch` with `AbortSignal.timeout(3000)` throws `TimeoutError` after about 3.0 s. Strata stops the work, and the next read is at normal speed |

## Phase 1: The reader and the eval

The model reads a message on its own. Nothing in the game changes yet.

- **Backend developer** (tests first):
  - `src/server/auction-master.ts`: the prompt with the rules and worked examples, the reading schema, the call with the settings above, the schema check, and every failure turned into a failed read: a timeout, Strata or the tunnel unreachable, a wrong key, or a bad shape.
  - Tests with `fetch` mocked:
    - a reading is returned with its tokens;
    - each failure is a failed read;
    - an answer outside the schema fails;
    - the abort signal stops the request.
  - `evals/auction-master/cases.json`: at least 80 cases, about half Spanish, covering every group in the spec's eval section.
  - `evals/auction-master/run.ts` and `npm run eval`.
- **User:** review the cases, and keep Strata running for the runs.
- **Backend developer:** run the eval. If it misses the bar, fix the prompt and run again. If the prompt can't reach the bar, SQ-15 (with about 9 GB of memory free when Strata starts) or Qwen4-35B-A3B (Strata's Compact pack, already downloaded) is next. A change of model needs your OK, since you start Strata.

**Done when:** AC-13 passes: the eval meets the bar. The timing is reported, and if more than 1 read in 10 takes over 3 seconds, you decide what to do before phase 2.

### Phase 1 eval (2026-12-14)

One run with SQ-10, met the bar on the first try, exit code 0.

| What | Result |
| --- | --- |
| Cases | 92, 56 of them offers, 49 in Spanish |
| Invented offers, wrong amounts, missed offers, failed reads | 0, 0, 0, 0 |
| Wrong language (outside the bar) | 4: "500", "$700" and "1k" in a Spanish room read as English; "fuor hundred" read as Spanish |
| Time per read | median 1.28 s, 90th percentile 1.38 s. 1 of 92 over 3 s (4.1 s, read 41, where the kept prefix was rebuilt) |
| Tokens per read | about 2,300 in, 2,170 of them reused, 26 out |

## Phase 2: Offers from the chat

The server reads active players' messages during auctions, applies offers in arrival order, and answers in the chat.

- **Database expert:** one migration that makes `messages.user_id` nullable and adds `readings`, applied to the development and test databases.
- **Backend developer** (tests first):
  - The contract: `from` on `ChatMessage` (with a nullable `userId`), and `offerFrom` and `reading` on a running `auction:state`.
  - `lastMessages` keeps the auction master's lines.
  - The switch, the warm-up read at game start, the per-room queue, the hold on the sale, and `placeBid` with two clocks. `offerFrom` is set by every offer.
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
  - Strata: installing it, starting it with the tunnel, the `.env` variables, and stopping it;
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

Failures go to the owner of the failing file. `npm run eval` isn't a gate: it needs Strata running on your PC, and it runs by hand when the prompt, the model or the settings change.

## Phase 6: Manual acceptance

You check AC-01 to AC-15 from the spec, by hand, with three players in separate browsers or private windows, the dev server started with `AUCTION_MASTER=on`, and Strata running with its tunnel. No agent runs this phase.
- AC-07 needs an offer typed in the countdown's last second.
- AC-10 needs a restart with `AUCTION_MASTER` unset, one with a wrong `AUCTION_MASTER_KEY`, and a read with Strata stopped.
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
