# Solution

## Why a total commutes and a step does not

Suppose Day 1 earns `10` tokens (cumulative total `10`) and Day 2 earns `15` tokens (cumulative total `25`):

- **Step / delta model (`paid += amount`, guarded by sequential `nonce` in the given program):**
  - **Order `1 -> 2`:** Step `(amount=10, nonce=1)` adds `10` (`paid = 10`, `nonce = 1`); step `(amount=15, nonce=2)` adds `15` (`paid = 25`, `nonce = 2`).
  - **Order `2 -> 1`:** Step `(amount=15, nonce=2)` arrives while `device.nonce == 0`, so `nonce == 0 + 1` fails with `BadNonce` (`paid` stays `0`, and `25` tokens are blocked until `nonce=1` arrives—or stuck forever if `nonce=1` is lost). Even without a nonce check, step deltas only commute if every message arrives once; if a message is dropped, the missing step is permanently lost.
  - **Applying a delta twice (duplicate):** Applying a delta `amount = 10` twice (`paid = paid + 10`, then `paid = paid + 10`) is **not idempotent**—it adds the step a second time and pays `20` instead of `10` (double-paying the device). That is the only reason the given program needed a `nonce` to reject duplicates with `BadNonce`.

- **Cumulative total model (`payout = max(0, total - paid)`, `paid = max(paid, total)`):**
  - **Order `10 -> 25`:** Claim `total = 10` sees `10 > paid (0)`, pays `10 - 0 = 10`, and sets `paid = 10`. Claim `total = 25` sees `25 > paid (10)`, pays `25 - 10 = 15`, and sets `paid = 25`. Final state: `paid = 25`, owner balance `= 25`.
  - **Order `25 -> 10`:** Claim `total = 25` sees `25 > paid (0)`, pays `25 - 0 = 25`, and sets `paid = 25`. Claim `total = 10` arrives later, sees `10 <= paid (25)`, and returns `Ok(())` without changing `paid` or transferring tokens. Final state: `paid = 25`, owner balance `= 25`.
  - **Applying a cumulative total twice (duplicate):** Sending `total = 25` twice pays `25 - 0 = 25` and updates `paid = 25` on the first call, and on the second call computes `total <= paid` (`25 <= 25`), paying `0` and leaving `paid = 25`. Because `max` and telescoping differences (`total - paid`) are idempotent and order-independent, replaying any cumulative total produces the exact same final state as applying it once.

## What the program compares

- **What `claim` compares the message with:**
  1. `instructions.key()` against the canonical `sysvar::instructions::ID` before reading any instruction data.
  2. The preceding instruction's `program_id` against `ed25519_program::ID` and its signer pubkey against `config.oracle`.
  3. The signed 40-byte payload against `claim_message(&device.key(), total)` (`device` PDA pubkey + little-endian `total`).
  4. The verified `total` against `device.paid` (paying `total - device.paid` only when `total > device.paid`, otherwise changing nothing).
- **What `claim` never compares it with:** any sequential nonce, any set or bitmap of previously seen message hashes or nonces, any timestamp/expiry window, or the transaction `caller`'s identity.

## Why the nonce could go

- **What the nonce guaranteed:** Strict sequential ordering (`1, 2, 3, ...`) and single redemption per message ID so a delta could not be added twice.
- **What the nonce did not guarantee:** Reliable delivery or out-of-order tolerance—two messages in flight at once could race and fail `BadNonce`, and one dropped message created an unfillable gap that froze all subsequent rewards.
- **What makes it unnecessary here:** Switching from additive deltas (`paid += amount`) to cumulative totals (`paid = max(paid, total)`, paying `total - paid`) makes every state transition monotonic and idempotent. Duplicates and stale out-of-order messages satisfy `total <= device.paid` and automatically pay zero, eliminating the need for a nonce or any history of seen messages.

## The boundary of the oracle's consent

- **What the oracle signs:** The 40-byte tuple `(device_pda_pubkey, cumulative_total_earned)` verified through the Ed25519 program instruction.
- **What a claim can never do beyond what was signed:**
  1. **Cannot redirect funds:** `owner_tokens` is constrained by `token::authority = device.owner` and `token::mint = config.mint`, so any relayer can submit the transaction, but tokens only ever transfer to the registered device owner's token account.
  2. **Cannot cross-apply a signature to another device:** `device.key()` is bound inside the signed message, so a signature for Device A fails `MessageMismatch` if submitted for Device B.
  3. **Cannot over-withdraw or replay for extra payout:** Cumulative tokens paid out for a device can never exceed the highest `total` signed by `config.oracle`, and `device.paid` never decreases.
