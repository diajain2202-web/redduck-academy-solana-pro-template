# Solution

## Why the caller does not matter

`claim` derives the user account from the requested owner's public key and constrains the
destination token account to that same owner and the configured mint. The caller is only the
transaction signer and fee recipient; changing the caller cannot redirect the user's share.
The claim zeroes `pending` before paying, and Solana transaction atomicity ensures a failed
transfer rolls that state change back. A later claim therefore cannot pay the same accrual twice.
Sending the full reward to the caller would let a keeper steal the user's accrued rewards.

## The caller's fee

The caller earns 1% of the pending reward, rounded down to the token's smallest unit, directly
from the vault. This is a small incentive for submitting and paying transaction costs without
requiring a service operator. The fee is capped at one whole token (`10^mint.decimals` base
units); the user's destination receives the rest. The test claims 1,000 tokens and verifies a
999-token user payout and a 1-token caller fee, demonstrating the cap.

## The price

The transaction caller brings an Ed25519 instruction immediately before `set_price`. Its
16-byte message is the little-endian `u64` price followed by the little-endian `i64` publish
time. Before reading the instruction list, the program requires the canonical instructions
sysvar address. It then verifies the precompile program ID and message layout, matches the
signing key to `config.oracle`, rejects zero or future-dated prices, and rejects updates older
than `config.max_price_age`. `buy` repeats the freshness check, so a once-fresh price cannot be
used indefinitely. The test performs the signed price update and trade in user-submitted
transactions; the bot is not used.

## What stays with the admin

Initialization and `accrue` still require the admin. Initialization establishes the configuration
and its oracle; `accrue` is the trusted source of reward liabilities, so arbitrary callers must
not be able to mint pending rewards. Paying an already-accrued reward and bringing a signed
price update are permissionless. There is no bot-only price instruction or bot field in config.
The integration test makes the boundary executable: it attempts accrual with a newly generated
non-admin wallet and expects rejection, then accrues as admin and claims with that same fresh
wallet. The test funds that wallet and creates its token account inline, rather than relying on
a fixture-provided caller.
