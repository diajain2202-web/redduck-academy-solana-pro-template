# Solution

## Which end of the band each value uses

- **Collateral (`Band.low = mid - conf`):** Used in both `borrow` and `liquidate`. Valuing collateral at the lowest plausible price within Pyth's confidence interval prevents undercollateralized borrowing when collateral uncertainty widens and ensures underwater positions are not shielded by optimistic collateral pricing.
- **Debt (`Band.high = mid + conf`):** Used in both `borrow` and `liquidate`. Valuing debt at the highest plausible price within Pyth's confidence interval maximizes the borrower's liability in both checks, protecting the vault against lending more than the collateral covers.

## The two lines

- **Why `borrow_ltv_bps` (`75%`) is stricter than `liquidation_ltv_bps` (`85%`):** Leaving a `10%` buffer between the maximum borrow threshold and the liquidation trigger prevents a newly opened loan at max LTV from becoming immediately liquidatable on a tiny price tick or confidence-band widening, and gives borrowers time to add collateral or repay before liquidation.
- **Checks `borrow` makes that `liquidate` does not:**
  1. `borrow` enforces the stricter `borrow_ltv_bps` ceiling (`debt_value / collateral_value <= borrow_ltv_bps`), whereas `liquidate` only checks that `debt_value / collateral_value > liquidation_ltv_bps`.
  2. `borrow` caps the collateral valuation price to `min(collateral_band.low, market.avg_collateral_price)` so a sudden upward price spike cannot be borrowed against before lasting `AVERAGE_WINDOW_SECONDS` (`300s`).
- **Why `liquidate` must not inherit them:** If `liquidate` used `avg_collateral_price`, a real collateral crash from `$100` to `$85` would still see an average near `$100` for up to 300 seconds, blocking liquidators from closing an insolvent position while bad debt accumulates. Similarly, applying `borrow_ltv_bps` or borrow-only guards to `liquidate` would interfere with liquidating positions that legitimately crossed `liquidation_ltv_bps`.

## The value from the market's own state

- **What `Market` stores and how it is updated:** `Market` stores `avg_collateral_price: u64` (USD with 6 decimals) and `last_price_update: i64`. Whenever `borrow` or `liquidate` reads the collateral price, `update_collateral_average` initializes `avg_collateral_price` to `collateral_band.low` on the first read (`last_price_update == 0`), holds it unchanged if `elapsed <= 0`, sets it to `collateral_band.low` if `elapsed >= AVERAGE_WINDOW_SECONDS` (`300s`), and otherwise updates it via linear time-weighting:
  $$\text{avg}' = \frac{\text{avg} \times (300 - \Delta t) + \text{low} \times \Delta t}{300}$$
- **Which instruction uses it and why:** `borrow` uses `min(collateral_band.low, market.avg_collateral_price)` to compute collateral value; `liquidate` updates the average when reading prices but values collateral strictly at spot `collateral_band.low`.
- **Short price spike vs. real price fall:** During a short upward spike (e.g., `$100` jumping to `$200` for `10s`), `avg_collateral_price` rises only to `$103.33`, so `min($200, $103.33) = $103.33` blocks the attacker from draining the debt vault against a temporary manipulation. When the price genuinely falls (e.g., `$100` dropping to `$85`), `min($85, $100) = $85` takes effect immediately in `borrow` (and `liquidate` uses `$85` directly), so neither instruction ever overvalues falling collateral.

## A price that is too old

- **What the program does:** `read_band` verifies that the Pyth `PriceUpdateV2` account matches the configured `feed_id` and calls `get_price_no_older_than(clock, max_price_age, feed_id)` (plus `publish_time <= clock.unix_timestamp`). If the price is older than `max_price_age`, both `borrow` and `liquidate` fail immediately with `MarketError::StalePrice` rather than acting on outdated prices.
- **Who can fix it:** **Anyone** can fix it by posting a fresh Pyth price update (from Hermes / Pyth's off-chain price service) to the Pyth receiver program in the same transaction or before calling `borrow` or `liquidate`—no admin or privileged operator key is required.
