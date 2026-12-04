# Clarification 01: The forced bid comes last

| Spec | Plan | Checklist | Status |
| --- | --- | --- | --- |
| [spec.md](spec.md) | [plan.md](plan.md) | [checklist.md](checklist.md) | Done |

## What changes

Today the marked player opens every auction at the starting price, so they hold the current offer from the first second. From now on, an auction starts with **no offer**. Everyone can offer the starting price, and the marked player's forced bid only applies if the countdown runs out with nobody offering.

## The new rules

- **The start:** the server still picks the item and marks a player who can pay its starting price, with the same marking order (AC-14). Nobody holds an offer yet. The countdown starts at 10 seconds.
- **The first offer:** any seated player, the marked one included, can offer **the starting price or more**. After that, every offer must beat the current one by at least $1, as before.
- **The countdown** restarts at 10 seconds on every accepted offer, as before.
- **When the countdown ends:**
  - with at least one offer, the highest offer wins, as before;
  - with no offer, **the marked player buys the item at its starting price**. That's the forced bid.
- Every auction still ends in exactly one sale.
- **The forced bid is binding, like any offer.** It applies even if the marked player has left, lost their seat or been banned, just as a bidder who leaves still buys.
- **What doesn't change:**
  - The marking order follows the last sale's marked player, not its buyer.
  - A marked player must be able to pay the starting price, because they may have to buy.

### Offers table

Only the `too_low` row changes. The checks keep their order:

| Check | Refused with |
| --- | --- |
| Before the first offer, the amount is at least the starting price. After it, the amount is at least $1 more than the current offer | `too_low`, with the current offer (`null` before the first) and the minimum the server accepts now. Built with both, because one number was ambiguous on a page with stale state |

`highest` can't happen before the first offer, because nobody holds it.

### Events

`auction:state` while running: `offer` and `bidder` are `null` until the first offer. Nothing else in the contract changes.

### UI

- **Running, before the first offer:**
  - "Ana is marked: if nobody offers, Ana buys at $100" replaces "Ana opened at $100".
  - The offer box says "No offers yet".
  - In Phase 3 the button reads **Bid $100**, the starting price, for every player, the marked one included.
- **Running, after an offer:** the current offer and who made it, as today. The marked line stays, so everyone knows who buys if bidding stops.
- **Screen readers:** the start is announced as "Tiger Queen is up at $100. Ana is marked". The sale is announced as "Tiger Queen sold to Ana for $100". The build added the item's name so two sales never read the same.

### Acceptance criteria

- **AC-02** changes: all three see the item's picture, name, family and starting price, who is marked, "No offers yet", and a countdown from 10.
- **AC-05** gains a refusal: before the first offer, an amount below the starting price.
- **AC-06** changes: when the countdown reaches zero with no offer, everyone sees the marked player buy at the starting price. With offers, the highest bidder buys. On every page the buyer's money and items change.
- **AC-15** (new): right after the start, a player who isn't marked presses **Bid $100**, the starting price. It becomes the current offer, and the countdown restarts at 10. If nobody raises, that player buys the item for $100 and the marked player pays nothing.

## Changes list

### Phase 2.1: No opening offer

Before phase 3. Testable without offers: the auction starts empty, and the marked player buys when the time runs out.

- **lead:** Update spec.md with these rules, the contract, the UI and the ACs, and point it to this clarification.
- **backend:** `offer` and `bidder` become nullable in `auction:state` and the snapshot. Tell frontend the shape.
- **backend:** The start writes no offer. On close with no offer, the marked player buys at the starting price.
- **backend:** Tests:
  - a new auction has no offer;
  - with no offer, the marked player buys at the starting price, once;
  - the next mark still follows the last sale's marked player.
- **frontend:** The panel before the first offer: the marked line, "No offers yet", and the start announcement.
- **frontend:** Update the auction e2e for the new texts.
- **qa:** Run the gates.
- **user:** Check AC-02 and AC-06 (with no offer) by hand, and approve moving to phase 3.

### Added to phase 3: Offers

- **backend:** Before the first offer, `too_low` below the starting price. Tests:
  - the first offer at exactly the starting price is accepted;
  - one below it is refused;
  - the marked player can make the first offer;
  - with one offer from a player who isn't marked, that player buys and the marked player pays nothing.
- **frontend:** **Bid $X** shows the starting price before the first offer.
- **frontend:** End-to-end test for AC-15.
- **user:** Also check AC-15 by hand.
