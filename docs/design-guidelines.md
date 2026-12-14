# Design guidelines: Candy pop

Web Auction looks like a board game night: soft lavender table, white cards, candy-colored buttons you want to press, and a cartoon item in the middle. It is playful, but the three things a player needs during an auction always win: **the current offer, the time left, and the Offer button**.

The reference mock-up is **H · Candy pop** on the [design canvas](https://claude.ai/artifact/3omekbWKbg9Q1WT8AZicxq#artboard-Candy). It shows the Players panel with cameras from spec 006. [Design directions](design-directions/README.md) has a picture of it and of the seven directions it was chosen from. Where this document and the mock-up differ, this document wins.

## Principles

1. **Clarity first, play second.** Decoration never competes with the offer, the timer or the Offer button. If a screen feels busy, remove color before removing information.
2. **Every color has a job.** Violet means "act", coral means "time", pastels tell items, amounts and players apart. Don't add colors for decoration.
3. **Chunky and touchable.** Big rounded shapes, raised buttons and targets of 44px or more, on every screen size.
4. **Lively, not jumpy.** Motion confirms what happened (an offer landed, a button was pressed). It never loops, flashes or moves on its own.
5. **Accessible by default.** Every rule below has passed WCAG 2.2 AA contrast. Color is never the only way to tell something.

## Color

### Tokens

| Token | Hex | Job |
| --- | --- | --- |
| `ink` | `#2E1065` | All main text, icons and item-art outlines |
| `ink-soft` | `#5B4F7A` | Secondary text: hints, timestamps, statuses |
| `page` | `#F3F0FF` | Page background (the table) and panels inside cards |
| `surface` | `#FFFFFF` | Cards, inputs, secondary buttons |
| `surface-soft` | `#FAF8FF` | Rows inside cards (player list) |
| `line` | `#E4DCFD` | Card shadow and dividers. Decoration only: never the only edge of a control |
| `line-strong` | `#8B7EC8` | Edges of inputs and secondary buttons (3:1 against white and `page`) |
| `brand` | `#7C3AED` | Primary buttons, focus ring, logo |
| `brand-strong` | `#6D28D9` | The current offer amount, links |
| `brand-deep` | `#5B21B6` | Ledge under primary buttons, auction master's name |
| `brand-soft` | `#EDE6FF` | Auction master chat bubble |
| `lemon` / ledge | `#FFE8A3` / `#F5C451` | Set tag, +$1 chip, item art background |
| `mint` / ledge | `#C7F9E0` / `#7DDDB0` | Points tag, +$10 chip, success background |
| `bubblegum` / ledge | `#FFD6E7` / `#F9A8C9` | Marked tag, +$50 chip |
| `sky` | `#DCEBFF` | Info tags ("Bruno opened at $40") |
| `coral` / ledge | `#FF8A80` / `#E0645B` | The countdown, and nothing else |

**Feedback** (text on its own background):

| State | Text | Background | Use |
| --- | --- | --- | --- |
| Success | `#047857` | `#C7F9E0` | "You won the Brass Pocket Watch" |
| Warning | `#9A3412` | `#FFE8A3` | "Offer is more than your money" |
| Danger | `#BE123C` | `#FFE4E6` | Failed actions, lost connection |

**Player colors.** Each seat keeps its color all game (avatar, chat name chip, scoreboard row). Text on them is always `ink`.

| Seat | 1 | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| Color | `#FDBA74` | `#C4B5FD` | `#86EFAC` | `#93C5FD` | `#F9A8D4` | `#FDE047` |

### Checked pairs

Text needs 4.5:1 (3:1 at 24px or 18.7px bold and up). Edges of controls and the focus ring need 3:1.

| Foreground | Background | Ratio |
| --- | --- | --- |
| `ink` | `surface` / `page` / `brand-soft` | 15.2 / 13.6 / 12.6 |
| `ink` | lemon / mint / bubblegum / sky | 12.6 / 13.1 / 11.6 / 12.6 |
| `ink` | coral (timer) | 6.7 |
| `ink` | player colors | 8.2 or more |
| `ink-soft` | `surface` / `page` / `brand-soft` | 7.4 / 6.6 / 6.1 |
| white | `brand` / `brand-deep` | 5.7 / 9.0 |
| `brand-strong` | `page` | 6.3 |
| `brand-deep` | `brand-soft` | 7.4 |
| `line-strong` (edge) | `surface` / `page` | 3.6 / 3.2 |
| `brand` (focus ring) | `surface` / `page` | 5.7 / 5.1 |
| Success / warning / danger text | their background | 4.7 / 6.0 / 5.2 |
| `success` (speaking ring) | `surface-soft` | 5.2 |

Never put `ink-soft` on coral or on player colors, and never put white text on pastels.

## Typography

Two Google fonts, loaded with `next/font/google`:

- **Fredoka** (500–700): headings, numbers (money, timer, room code), buttons, avatar initials. Its round letters are where most of the cartoon feel comes from.
- **Inter** (400–700): body text, labels, hints, chat. It keeps long text easy to read.

| Role | Font | Size / weight | Example |
| --- | --- | --- | --- |
| Hero number | Fredoka | 56 / 700, line-height 1 | Current offer `$150` |
| Timer | Fredoka | 48 / 700, line-height 1 | `7` |
| Page title | Fredoka | 32 / 700, line-height 1.1 | Item name |
| Panel title | Fredoka | 18 / 600 | "Players · 5 of 6" |
| Big button | Fredoka | 19 / 700 | "Offer $160" |
| Button | Fredoka | 15–16 / 600–700 | "Copy code", "+$10" |
| Body | Inter | 15–16 / 400–600, line-height 1.5 | Player names |
| Small | Inter | 13–14 / 500–600 | Hints, statuses, tags, chat |
| Meta | Inter | 12 / 700 | Chat author and time. Smallest size allowed |

- Sentence case everywhere. No all-caps labels.
- Room codes use Fredoka 700 with `letter-spacing: 0.12em`.
- Right-align money columns so changing numbers don't shift the row.

## Spacing and layout

- **4px base.** Use 4, 8, 12, 16, 20, 24, 28. Nothing in between.
- **Page:** max width 1232px, centered. Padding 24px from 640px up, 16px below.
- **Cards:** padding 20–26px. Gap between cards 16–20px. Gap inside a card 12–22px.
- **Room layout:**
  - A main column (item, timer, current offer, offer form) and a side column (chat), about 3 : 2.
  - The Players panel runs the full width below both.
  - Below about 860px they stack: the game, the Players panel, then the chat.
- **Phones (360px and up):** no horizontal scrolling. The timer badge shrinks to 88px and the hero number to 44px. The offer form should stay reachable without scrolling back up, for example as a bar fixed to the bottom of the screen during an auction.

## Shape and depth

| Element | Radius |
| --- | --- |
| Cards | 28px |
| Panels inside cards (current offer) | 22px |
| Big inputs and the big button | 18px |
| Buttons, chips, chat input | 14px |
| Avatars and icon tiles | 12px |
| Tags | Fully round (pill) |
| Timer | Circle |

- **Cards** sit on the page with a flat, blur-free shadow: `box-shadow: 0 8px 0 #E4DCFD`. No borders.
- **Buttons are raised.** They have a 4–5px bottom border (the "ledge") in a darker shade of their fill. On press, the button moves down 2px and the ledge shrinks by 2px, so it looks pushed in.
- **Item art** sits on a lemon tile tilted `-4deg`. That tilt is the only rotated element on the screen.

## Components

**Primary button.** `brand` fill, white Fredoka text, 5px `brand-deep` ledge. 56px tall for the main action, 44px elsewhere. One primary button per area. Its label names the action and, when there is one, the amount: "Offer $160", not "Submit".

**Secondary button.** `surface` fill, `ink` text, 2px `line-strong` border and a 4px `line-strong` ledge. For "Copy code", "Leave" and similar actions.

**Quick-raise chips.** Each amount always has the same color: +$1 lemon, +$10 mint, +$50 bubblegum, each with its own ledge and `ink` text. They change the value in the offer field. They don't send the offer.

**Text input.** `surface` fill, 2px `line-strong` border, 56px tall for the offer (Fredoka 22 / 700 value, `$` prefix in `ink-soft`) and 44px for chat. Every input has a visible label, except chat, which has a visually hidden one. Hints are tied to the input with `aria-describedby`.

**Card.** `surface`, 28px radius, flat shadow, Fredoka panel title.

**Tag.** Pill, pastel background, `ink` text at 13 / 600. Shows facts about an item (set, points, who opened).

**Avatar.** 36px rounded square in the seat's color with the initial in Fredoka 700. Decorative (`aria-hidden`): the name next to it is the real content.

**Timer badge.** 112px coral circle, 6px `#E0645B` ledge, big `ink` number with "seconds" under it. It uses `role="timer"` with an `aria-label` such as "7 seconds left". Screen readers hear updates only at key moments (10, 5, sold), through a polite live region, not every tick.

**Current offer panel.** `page` background inside the item card. The amount in Fredoka 56 `brand-strong`, then the bidder's avatar and "by Ana".

**Player tile.** The Players panel shows one tile per player, in seat order, in a single row of six slots (12px gap). With fewer than 6 players, the last slots stay empty, so tiles keep their size. On narrower screens the row wraps: three per row on tablets, two on phones. Each tile has a `surface-soft` background, an 18px radius and 6px padding.
- **The view,** on top: 4:3 with a 14px radius. With the camera on, the video fills it, and the player's own video is mirrored. With the camera off, it shows the seat's 64px avatar on `page`.
- **On the view:** "You" (white) and "Marked" (bubblegum) pills at the top left. A 28px white microphone chip sits at the bottom right, with a crossed-out icon when the microphone is off. Its text alternative says the state ("Microphone off").
- **Under the view:** the name, with the money right-aligned. Then "online" or "away" with the item count. Then the tags that already exist: "Room master", "Done", "Out of money", "Watching", "Muted until 21:45". The room master's **Manage** button runs the full width at the bottom.
- **Away players** fade their avatar and also show the word "away", not only the faded look.
- **Speaking:** a 3px `success` ring around the view, with a 2px `surface-soft` gap. It's decorative (`aria-hidden`), since the sound itself says who's speaking.

**Mic and camera toggles.** The player's own **Mic** and **Camera** buttons sit in the Players panel heading, with `aria-pressed`. Their label never changes: the icon and the fill show the state.
- **Off:** the secondary button, with a crossed-out icon.
- **On:** `brand-soft` fill, a 2px `brand` border, a `brand-deep` ledge, and `brand-deep` text and icon.
- They don't use the primary style, so a camera left on never competes with the Offer button.

**Chat.**
- The list is an `ol` with `role="log"`.
- Auction master messages sit in a `brand-soft` bubble (radius `18 18 18 6`) with "Auction master · 20:15" in `brand-deep`.
- Player messages are plain text with the name in bold.
- New messages appear at the bottom. Don't scroll the list while the player is reading older messages.

**States.**
- Loading: `surface-soft` placeholder blocks with the same shapes as the content.
- Empty: one friendly line and the next action ("No one has offered yet. Open with $1?").
- Error: the danger pair, an icon and a sentence that says what happened and what to do next.
- Never show a blank card.

## Icons and illustration

- **Icons:** inline SVG on a 24px grid, 2–2.4px stroke, round caps and joins, `ink` or white. Decorative icons get `aria-hidden="true"`. Icon-only buttons get an `aria-label`. No emoji as icons.
- **Item art:** cartoon objects with a 3px `ink` outline and flat fills from the palette. A face (two dot eyes, a smile, pink cheeks `#FDA4AF`) is optional. Faces belong to items only, never to icons or people. Item art is decorative because the item name sits next to it.

## Motion

- Presses: 120–200ms, ease-out.
- New highest offer: the amount pops (scale 1 → 1.06 → 1, 200ms).
- Last 3 seconds: the timer badge gives one gentle pulse per second.
- Sold: one short celebration on the item card (under 1 second).
- Wrap every animation in `@media (prefers-reduced-motion: no-preference)`. With reduced motion, things change instantly.
- Nothing flashes more than 3 times a second. Nothing loops forever.

## Writing

- Short, friendly, plain. Talk to the player as "you".
- Buttons start with a verb: "Offer $160", "Copy code", "Leave room".
- Money is always written with a dollar sign and no decimals: `$150`.
- Errors say what happened and what to do: "That code doesn't match an open room. Check it with the host."

## Accessibility checklist

- Contrast: only the pairs listed under [Checked pairs](#checked-pairs). A new pair gets checked before it ships.
- Focus: every interactive element shows `outline: 3px solid #7C3AED; outline-offset: 3px` on `:focus-visible`.
- Targets: 44 × 44px minimum, including chips and icon buttons.
- Real elements: `button` for actions, `a` for navigation, `label` for every input, headings in order.
- Color is never alone: the timer shows a number, statuses show words, the marked player has a "Marked" tag.
- Live updates: chat is a log, and the timer and offer updates are polite announcements at key moments only.
- Keyboard: everything works without a mouse. Enter in the offer field sends the offer.
- Zoom: the room works at 200% zoom and at 360px wide.

## Tailwind setup

The project uses Tailwind CSS 4 (`@import "tailwindcss"` in `src/app/globals.css`). The tokens become theme variables, so utilities like `bg-brand`, `text-ink-soft`, `rounded-card` and `font-display` exist.

```tsx
// src/app/layout.tsx
import { Fredoka, Inter } from "next/font/google";

const fredoka = Fredoka({ subsets: ["latin"], display: "swap", variable: "--font-fredoka" });
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

// <html lang="en" className={`${fredoka.variable} ${inter.variable}`}>
```

```css
/* src/app/globals.css */
@import "tailwindcss";

@theme inline {
  --font-sans: var(--font-inter);
  --font-display: var(--font-fredoka);
}

@theme {
  --color-ink: #2e1065;
  --color-ink-soft: #5b4f7a;
  --color-page: #f3f0ff;
  --color-surface: #ffffff;
  --color-surface-soft: #faf8ff;
  --color-line: #e4dcfd;
  --color-line-strong: #8b7ec8;

  --color-brand: #7c3aed;
  --color-brand-strong: #6d28d9;
  --color-brand-deep: #5b21b6;
  --color-brand-soft: #ede6ff;

  --color-lemon: #ffe8a3;
  --color-lemon-ledge: #f5c451;
  --color-mint: #c7f9e0;
  --color-mint-ledge: #7dddb0;
  --color-bubblegum: #ffd6e7;
  --color-bubblegum-ledge: #f9a8c9;
  --color-sky: #dcebff;
  --color-coral: #ff8a80;
  --color-coral-ledge: #e0645b;

  --color-success: #047857;
  --color-warning: #9a3412;
  --color-danger: #be123c;
  --color-danger-soft: #ffe4e6;

  --color-seat-1: #fdba74;
  --color-seat-2: #c4b5fd;
  --color-seat-3: #86efac;
  --color-seat-4: #93c5fd;
  --color-seat-5: #f9a8d4;
  --color-seat-6: #fde047;

  --radius-chip: 14px;
  --radius-field: 18px;
  --radius-panel: 22px;
  --radius-card: 28px;

  --shadow-card: 0 8px 0 var(--color-line);
}

body {
  background: var(--color-page);
  color: var(--color-ink);
}

:focus-visible {
  outline: 3px solid var(--color-brand);
  outline-offset: 3px;
}
```

The success and warning backgrounds reuse `mint` and `lemon`.
