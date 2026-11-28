# Solution

## The two numbers

- **Pool (`Pool.reward_per_token: u128`):** the cumulative reward accrued per staked token base unit since pool inception, scaled by `REWARD_PRECISION = 10^18` so small rewards on large total stakes do not truncate to zero. Each `add_rewards(amount)` increments `reward_per_token` by `floor(amount * 10^18 / pool.total_staked)` in $O(1)$ without touching any staker account.
- **Staker (`Staker.reward_per_token_paid: u128` and `Staker.pending: u64`):** `reward_per_token_paid` records the value of `pool.reward_per_token` at the staker's last settlement, and `pending` holds rewards already settled during prior `stake` or `unstake` calls that have not yet been transferred out.
- **Formula:**
  $$\text{owed} = \text{staker.pending} + \left\lfloor \frac{(\text{pool.reward\_per\_token} - \text{staker.reward\_per\_token\_paid}) \times \text{staker.stake}}{10^{18}} \right\rfloor$$

## Settle first

`pool.reward_per_token - staker.reward_per_token_paid` measures the reward per token earned over the window since the staker's last action, during which the staker held their **previous** `stake`. Settling before changing `staker.stake` locks in rewards on that prior balance into `staker.pending` and advances `reward_per_token_paid` to the current `pool.reward_per_token`, so the new stake only applies to future rewards.

With numbers: suppose Alice and Bob each stake `100` tokens (`total_staked = 200`), and `100` reward tokens arrive, raising `reward_per_token` from `0` to `0.5 * 10^18`. Alice then deposits `300` more tokens (`new_stake = 400`).
- **Settling first (correct):** Alice is credited `(0.5 * 10^18 - 0) * 100 / 10^18 = 50` tokens into `pending`, `reward_per_token_paid` becomes `0.5 * 10^18`, and `stake` becomes `400`.
- **Changing stake first (wrong):** If `stake` became `400` before settling, Alice would be credited `(0.5 * 10^18 - 0) * 400 / 10^18 = 200` tokens—twice the entire `100`-token reward, draining Bob's `50` tokens and failing on vault balance. Conversely, if Alice unstaked all `100` tokens before settling, `stake` would be `0` and `(0.5 * 10^18 - 0) * 0 / 10^18 = 0`, forfeiting her `50` earned tokens.

## The staker nobody touches

Nothing writes to an inactive staker's account while rewards arrive or while other stakers stake, unstake, or claim. Because `pool.reward_per_token` accumulates $\sum_i \frac{\text{reward}_i}{\text{total\_staked}_i}$ across every reward event $i$, and an untouched staker's `stake` stays constant across the entire interval from `reward_per_token_paid` to `pool.reward_per_token`, linearity gives:
$$\left(\sum_i \frac{\text{reward}_i}{\text{total\_staked}_i}\right) \times \text{stake} = \sum_i \left(\frac{\text{reward}_i}{\text{total\_staked}_i} \times \text{stake}\right)$$
Whenever that staker eventually calls `claim`, `stake`, or `unstake`, `settle_staker` computes their exact cumulative share across all intervening reward rounds in a single $O(1)$ calculation.

## What lazy loading does not cover

Lazy loading cannot handle **time- or condition-triggered actions that must execute on a deadline or threshold even when the account owner never sends a transaction**—for example, liquidating an undercollateralized margin/lending position when collateral falls below the maintenance ratio, or expiring/settling an order at a fixed timestamp. Because lazy settlement only runs when the position owner touches their account, an underwater or adverse party has no incentive to submit a transaction. To cover that, the design needs an **untrusted executor** (role inversion): a permissionless instruction that any third-party keeper can call once the on-chain condition is met, funded by a bounded execution bounty from the liquidated position or protocol so keepers are paid to trigger it promptly.
