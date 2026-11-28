# Solution

## Dependency 1: the ephemeral rollup

**Would the product make sense without it?** **Yes.** A round-based staking game where players deposit tokens into an escrow vault and a winner collects the pot works natively on Solana L1 (either via on-chain moves for turn-based rounds or signed off-chain moves settled on L1). The ephemeral rollup is an execution-layer optimization, not what gives the game its purpose.

**Should the rounds run on the rollup at all?** **Yes, if rounds involve frequent multi-player moves against shared game state**, because of **Solana's per-account write-lock serialization and block-level writable-account compute cap (12,000,000 CU per writable account per block, alongside the 64-account per-transaction limit)**. On Solana L1, every in-round action by every player writes to the same shared round/board state account, serializing all players behind a single writable account lock per 400ms slot and capping total round throughput at 12M CU per block. Running high-frequency moves on an ephemeral rollup isolates the round's shared state off-chain and collapses the entire round into one L1 `settle` transaction. *(If the game had only a single entry per player with no interactive moves, rounds would belong on Solana L1 directly.)*

**The exit:**
- **What triggers it:** `Clock::get()?.unix_timestamp >= round.deadline + SETTLE_GRACE_SECONDS` (`3,600` seconds / 1 hour after `round.deadline`) while `round.settled == false`.
- **Who can trigger it:** Each participating player calls `refund` for their own `Entry` PDA—no executor or admin signature is required.
- **How long it takes:** Available after the 1-hour settlement grace period (`SETTLE_GRACE_SECONDS = 3_600`) and completes in a single L1 transaction.
- **Where the players' funds are while it happens:** All staked tokens remain locked on Solana L1 inside the SPL token `vault` PDA (whose authority is the `config` PDA) for the entire lifecycle of the round. The rollup executor never holds custody of the tokens and can only distribute the pot via `settle` before the grace window expires.

## Dependency 2: the external DEX

**Would the product make sense without it?** **Yes.** Players can already enter any round directly with the game's native token via `join`. Paying in another token through `join_with_swap` is a convenience feature, not a core requirement.

**The exit:**
- **What triggers it:** `config.admin` calls `propose_dex(new_dex)` when the current DEX is shut down, deprecated, or compromised, and `apply_dex()` activates `new_dex` once `config.dex_change_at` is reached—replacing `config.dex_program` in `join_with_swap` with no program upgrade.
- **Who can trigger it:** `config.admin` initiates `propose_dex` (and can abort via `cancel_dex` during the delay), and **anyone** can call `apply_dex` once the timelock expires.
- **How long it takes:** `DEX_CHANGE_DELAY = 86_400` seconds (24 hours) between `propose_dex` and `apply_dex`.

**If the key were stolen:**
- **What an attacker could do:** With `config.admin`, an attacker could call `propose_dex(rogue_program)` to schedule a malicious swap program, **but cannot switch it immediately** because `apply_dex` enforces the 24-hour timelock. During that 24-hour window, the team and players can detect `config.pending_dex` on-chain, cancel it (`cancel_dex`), or freeze/upgrade via governance, and players can avoid `join_with_swap`.
- **What limits the damage:** Even if a malicious DEX were eventually applied, (1) `vault` is **never** passed as a signer in `join_with_swap`'s CPI, so existing vault funds cannot be drained; (2) `join_with_swap` enforces `vault.amount - before >= min_amount`, capping any loss on a new entry to the player's own slippage tolerance; and (3) `join` does not use the DEX at all, so the core game continues uninterrupted.

## Dependency 3: the upgrade authority

**Would the product make sense without it?** **Yes.** Players do not depend on an external service holding instant upgrade keys for the game to work; once audited, the program works with an immutable binary or a self-custodied timelocked governance authority.

**The exit:**
- **Who holds the key:** Transfer the BPF Loader Upgradeable `upgrade_authority` away from the third-party 2-of-3 service multisig to a **protocol-owned Squads multisig with a higher threshold (e.g., 3-of-5 or 4-of-7 independent signers across core contributors and external security signers)**.
- **How a change takes effect:** Configure an on-chain **timelock (e.g., 48–72 hours)** in Squads between reaching threshold approval and executing `ProgramUpgrade` (giving users time to inspect the verifiable build or exit active rounds), and once the contract is mature, **permanently revoke** (`solana program set-upgrade-authority --final`) the upgrade authority so no key can alter the bytecode.

**If the key were stolen:** Today, with 2-of-3 signers held by a third party and **zero timelock**, compromising two signers (or rogue insiders at the provider) allows deploying a malicious program binary **immediately in a single block**, replacing `settle` or `refund` with code that signs with the `config` PDA and drains the entire `vault`.

## What you implemented

- **State (`src/state/config.rs`):** Added `dex_program: Pubkey` (initialized to `DEX_PROGRAM_ID`), `pending_dex: Pubkey`, and `dex_change_at: i64` to `Config`.
- **Constants (`src/constants.rs`):** Added `SETTLE_GRACE_SECONDS = 3_600` (1 hour) and `DEX_CHANGE_DELAY = 86_400` (24 hours).
- **Instructions:**
  - `refund` (`src/instructions/refund.rs`) & updated `settle` (`src/instructions/settle.rs`): Gives the rollup executor a 1-hour grace period (`SETTLE_GRACE_SECONDS = 3_600`) after `round.deadline` to handle normal L1 latency or brief outages; once that window passes without settlement, `settle` is locked out and any player can reclaim their staked tokens and `Entry` rent independently.
  - `propose_dex`, `apply_dex`, and `cancel_dex` (`src/instructions/change_dex.rs`) & updated `join_with_swap` (`src/instructions/join_with_swap.rs`): Checks `dex_program` against `config.dex_program` instead of a hardcoded constant and requires a 24-hour timelock (`DEX_CHANGE_DELAY = 86_400`) before a new venue activates—long enough for on-chain monitoring and incident response if the admin key is compromised, while allowing fast recovery without a program upgrade.
