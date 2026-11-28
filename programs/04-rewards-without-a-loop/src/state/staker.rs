use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Staker {
    pub owner: Pubkey,
    pub stake: u64,
    /// Snapshot of `pool.reward_per_token` when this staker was last settled.
    pub reward_per_token_paid: u128,
    /// Rewards already settled on prior actions and not yet claimed.
    pub pending: u64,
    pub bump: u8,
}
