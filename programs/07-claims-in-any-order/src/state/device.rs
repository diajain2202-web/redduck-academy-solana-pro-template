use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Device {
    pub owner: Pubkey,
    /// Cumulative reward amount already paid out to this device's owner.
    pub paid: u64,
    pub bump: u8,
}
