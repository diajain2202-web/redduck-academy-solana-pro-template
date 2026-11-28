use anchor_lang::prelude::*;

pub const DEX_PROGRAM_ID: Pubkey = pubkey!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");

/// Grace window after `round.deadline` for the rollup executor to settle before
/// players can unilaterally reclaim their stakes via `refund`.
pub const SETTLE_GRACE_SECONDS: i64 = 3_600;

/// Timelock delay before a proposed swap venue replacement can be activated.
pub const DEX_CHANGE_DELAY: i64 = 86_400;
