use anchor_lang::prelude::*;

pub const MAX_ORACLE_KEYS: usize = 4;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub bump: u8,
    #[max_len(MAX_ORACLE_KEYS)]
    pub oracle_keys: Vec<Pubkey>,
}
