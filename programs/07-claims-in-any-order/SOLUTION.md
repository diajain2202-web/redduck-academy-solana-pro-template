# Solution

## Why a total commutes and a step does not

Suppose Day 1 earns `10` tokens (cumulative total `10`) and Day 2 earns `15` tokens (cumulative total `25`):

- **Given program (step `amount` + sequential `nonce`):**
  - **Order `1 -> 2`:** Message `(10, nonce=1)` pays `10` (`nonce` becomes `1`); message `(15, nonce=2)` pays `15` (`nonce` becomes `2`). Total paid: `25`.
  - **Order `2 -> 1`:** Message `(15, nonce=2)` arrives first while `device.nonce == 0`, so `nonce == 0 + 1` fails with `BadNonce` (`25` tokens never arrive). If `(10, nonce=1)` is lost, `(15, nonce=2)` is permanently blocked forever.
  - **Duplicate:** Replaying `(10, nonce=1)` fails with `BadNonce` because `device.nonce` is already `1`.

- **This program (cumulative `total` + monotonic `paid` watermark):**
  - **Order `10 -> 25`:** Claim `10` sees `10 > paid (0)`, pays `10 - 0 = 10`, and sets `paid = 10`. Claim `25` sees `25 > paid (10)`, pays `25 - 10 = 15`, and sets `paid = 25`. Final state: `paid = 25`, owner balance `= 25`.
  - **Order `25 -> 10`:** Claim `25` sees `25 > paid (0)`, pays `25 - 0 = 25`, and sets `paid = 25`. Claim `10` arrives later, sees `10 <= paid (25)`, and returns `Ok(())` without changing `paid` or transferring tokens. Final state: `paid = 25`, owner balance `= 25`.
  - **Duplicate:** Replaying `25` sees `25 <= paid (25)` and returns `Ok(())` as a no-op; `paid` stays `25` and no extra tokens move.

Because `paid` tracks the running maximum $\max(\text{paid}, \text{total})$ and pays the telescoping increment $\max(0, \text{total} - \text{paid})$, the final `paid` value and cumulative payout depend only on the maximum total seen, regardless of message order, dropped intermediate messages, or duplicates.

## What the program compares

- **What `claim` compares the message with:**
  1. `instructions.key()` against the canonical `sysvar::instructions::ID` before reading any instruction data.
  2. The preceding instruction's `program_id` against `ed25519_program::ID` and its signer pubkey against `config.oracle`.
  3. The signed 40-byte payload against `claim_message(&device.key(), total)` (`device` PDA pubkey + little-endian `total`).
  4. The verified `total` against `device.paid` (paying `total - device.paid` only if `total > device.paid`, otherwise changing nothing).
- **What `claim` never compares it with:** any sequential nonce, any set/bitmap of previously seen message hashes or nonces, any timestamp/window, or the transaction `caller`'s identity.

## Why the nonce could go

- **What the nonce guaranteed:** Each oracle signature could be redeemed at most once and strictly in `1, 2, 3, ...` order.
- **What the nonce did not guarantee:** Network ordering or delivery. Two in-flight claims could swap order and reject the newer reward, and a single dropped message created an unfillable gap that froze all future claims.
- **What makes it unnecessary here:** Replacing additive deltas with cumulative totals makes state updates monotonic and idempotent (`paid` only moves upward to `total` and pays only the unpaid delta `total - paid`). Replaying an already-covered message or delivering an older message after a newer one produces `total <= device.paid`, which naturally pays zero without needing per-message replay history.

## The boundary of the oracle's consent

- **What the oracle signs:** The 40-byte tuple `(device_pda_pubkey, cumulative_total_earned)` verified by the Ed25519 precompile.
- **What a claim can never do beyond what was signed:**
  1. **Cannot redirect funds:** `owner_tokens` is constrained by `token::authority = device.owner` and `token::mint = config.mint`, so any relayer can submit the claim, but tokens only ever go to the registered device owner's token account.
  2. **Cannot cross-apply a signature to another device:** `device.key()` is embedded in the signed message, so a signature for Device A fails `MessageMismatch` on Device B.
  3. **Cannot over-withdraw or replay for extra payout:** Total tokens ever paid out for a device can never exceed the highest `total` signed by `config.oracle`, and `device.paid` never decreases.
