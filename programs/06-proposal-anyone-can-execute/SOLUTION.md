# Solution

## Why anyone may execute

Once a proposal has collected at least `config.threshold` member approvals, the action to run—its target `program_id`, exact ordered `metas` (account pubkeys, writability flags, and vault signer flag), and serialized `data`—is already committed inside the `Proposal` PDA account. The executor is only an untrusted transaction relayer paying the network fee to trigger that pre-approved state transition.

- **What the executor can choose:** *when* (prior to `expires_at`) to submit the `execute` transaction, and which wallet pays the transaction fee.
- **What the executor cannot change:** the target program, any account address, any account's `is_writable` or `is_signer` privilege, the instruction payload bytes, or whether the proposal runs more than once (`proposal.executed` is flipped to `true` and checked before execution).

## What the PDA signs

At execution, `execute` reconstructs the exact `Instruction { program_id, accounts, data }` stored in `Proposal` and invokes it via `invoke_signed` using the `["vault", config.vault_bump]` seeds. The vault PDA therefore signs **only that exact CPI instruction** with its pre-committed accounts and payload.

It cannot sign anything not stored in the `Proposal` account because:
1. Only `open_multisig` can produce a valid `invoke_signed` signature for the PDA derived from `[b"vault"]` under `open_multisig`'s program ID.
2. `execute` builds the CPI `Instruction` exclusively from `proposal.program_id`, `proposal.metas`, and `proposal.data`—never from caller-supplied instruction arguments—and verifies that every `AccountInfo` in `remaining_accounts` matches `proposal.metas` one-by-one (and `proposal.program_id` for the target program) while disallowing `is_signer` on any non-vault account.

## What stays with the members

- **`create_proposal`:** Requires a member (`config.is_member(&proposer)`) to sign and pay the account rent so strangers cannot spam the multisig with arbitrary proposals.
- **`approve`:** Requires distinct members (`config.is_member(&member)` and not already in `proposal.approved_by`) to sign, because approval represents governance consent to authorize the treasury vault PDA to act.
- **Pre-expiry `cancel`:** Requires the proposer or a member to sign so outsiders cannot abort an active proposal before its deadline.

## The exits

A proposal that never reaches `config.threshold` ends in one of two ways via `cancel`:
1. **Early cancellation:** Before `expires_at`, the proposer or any multisig member calls `cancel`, which verifies `!proposal.executed`, closes the `Proposal` PDA (`close = caller`), and returns its rent lamports.
2. **Expiry cleanup:** Once `Clock::get()?.unix_timestamp >= proposal.expires_at`, anyone can call `cancel` to close the stale `Proposal` PDA and claim its rent lamports as a cleanup incentive.

Until the proposal is closed, the **proposer** funds the account's rent-exempt lamport balance (paid at `create_proposal` when initializing the `Proposal` PDA).
