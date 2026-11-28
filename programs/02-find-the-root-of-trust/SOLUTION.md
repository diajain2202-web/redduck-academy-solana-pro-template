# Solution

## The chain as found

`withdraw` read instruction zero from the caller-supplied `instructions` account with
`load_instruction_unchecked`, then checked that its program ID was Ed25519. The loader only
interpreted the account's bytes; it did not establish that the account was the instructions
sysvar. A caller could create an ordinary account with a fabricated sysvar layout and claim that
an arbitrary key had signed an arbitrary message.

Next, `withdraw` checked the parsed key against `allowlist.keys`. Anchor verified that the
allowlist was owned by this program, but `create_allowlist` let any signer create a
program-owned allowlist containing any keys. Program ownership therefore did not make its
contents trustworthy. Finally, the message was compared with the vault, recipient token account,
and amount for this withdrawal. This bound the request to the purported signature, but did not
prove that a real oracle signed it. The config was a PDA and supplied the mint and vault
authority, but its original state did not hold or authenticate the allowed keys.

## Where the chain ended

The authorization chain ended at the caller-controlled instructions account and allowlist. The
exploit test created an ordinary system-owned account containing a fabricated instructions-sysvar
entry for an attacker key, created an allowlist containing that key through the original
permissionless allowlist instruction, and withdrew successfully before the fix. The integration
test runs that original withdrawal path behind the `legacy-test` build feature, so it is absent
from ordinary builds. The fixed integration test then confirms that the same forged instructions
account is rejected by the address constraint before its data is read.

## The root

The root is the `config` account at the program-derived address for the `b"config"` seed. During
initialization, the program validates a nonempty, unique list of at most four oracle keys and
stores it in this config. `withdraw` checks the Ed25519 instruction's parsed key against that
list and checks its message against the actual vault, recipient token account, and requested
amount. It also requires the instructions account to have the canonical Solana instructions
sysvar address before using the checked sysvar loaders.

The PDA prevents callers from substituting or creating a different config account at that
address. It does not authenticate the first initializer: deployment must ensure that the
intended administrator initializes the program with the intended oracle keys.

## One root for every instruction

`initialize` creates the config PDA and records its oracle keys, mint, and bump. The deposit
context and handler are defined in `src/lib.rs`: it validates the same config PDA and constrains
the vault token account to that config as its authority and to the configured mint. `withdraw`
validates the PDA and the same vault constraints, then uses its oracle keys and mint. A deposit
regression supplies a different, program-owned config-shaped account and confirms the PDA seed
constraint rejects it. The caller-created `create_allowlist` instruction is available only in
the legacy test build and is absent from ordinary program builds.
