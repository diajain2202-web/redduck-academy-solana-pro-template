use anchor_lang::prelude::*;

use crate::{PoolError, Staker};

pub mod add_rewards;
pub mod claim;
pub mod initialize;
pub mod stake;
pub mod unstake;

pub use add_rewards::*;
pub use claim::*;
pub use initialize::*;
pub use stake::*;
pub use unstake::*;

pub const REWARD_PRECISION: u128 = 1_000_000_000_000_000_000;

/// Credits any rewards accrued since `staker.reward_per_token_paid` using the staker's
/// current `stake`, and advances the staker's marker to `reward_per_token`.
pub fn settle_staker(staker: &mut Staker, reward_per_token: u128) -> Result<()> {
    let delta = reward_per_token
        .checked_sub(staker.reward_per_token_paid)
        .ok_or(PoolError::MathOverflow)?;
    if delta > 0 && staker.stake > 0 {
        let earned = delta
            .checked_mul(staker.stake as u128)
            .ok_or(PoolError::MathOverflow)?
            / REWARD_PRECISION;
        let earned_u64 = u64::try_from(earned).map_err(|_| PoolError::MathOverflow)?;
        staker.pending = staker
            .pending
            .checked_add(earned_u64)
            .ok_or(PoolError::MathOverflow)?;
    }
    staker.reward_per_token_paid = reward_per_token;
    Ok(())
}
