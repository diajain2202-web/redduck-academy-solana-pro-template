# Solution

## The chain as found

Originally, `withdraw` read instruction zero from the caller-supplied instructions account
using an unchecked layout parser. It checked the parsed program ID was Ed25519, checked the
signing key against `allowlist.keys`, and compared the parsed message with the vault, recipient,
and amount. The Ed25519 ID check only examined bytes from the supplied account; it did not prove
that Solana's instructions sysvar supplied those bytes. The allowlist was program-owned, but
anyone could create one and choose its keys. The message bound the purported signature to the
withdrawal, but did not prove that the configured oracle had signed it.

## Where the chain ended

The original authorization ended at two caller-controlled values: the instructions account and
the allowlist. Before the fix, the forged sysvar and fake allowlist exploit was executed and
successfully transferred tokens. The current regression supplies the forged sysvar layout and
attacker key, includes a fake allowlist-shaped account, and asserts that the fixed withdrawal
fails before reading the sysvar or transferring tokens.

## The root

The root is the `config` account at the PDA derived from the `b"config"` seed. Initialization
stores a nonempty, unique list of at most four oracle keys in that PDA. Withdrawal checks the
parsed Ed25519 key against that list, compares the signed message with the actual vault,
recipient, and requested amount, and constrains the instructions account to Solana's canonical
instructions-sysvar address before using its checked loaders.

A caller cannot substitute another config at the PDA address. This does not authenticate the
first initializer, so deployment must ensure the intended administrator initializes the program
with the intended oracle keys.

## One root for every instruction

`initialize`, `deposit`, and `withdraw` use the same config PDA. The deposit context and handler
are in `src/lib.rs`; it checks the config seeds, binds the mint to `config.mint`, and constrains
the vault token account to that mint and the config as authority. Withdrawal checks the same
config seeds and vault mint/authority constraints, then uses the keys stored in config. The
permissionless allowlist instruction and its account type have been removed entirely.
