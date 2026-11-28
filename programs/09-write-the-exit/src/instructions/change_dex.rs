use anchor_lang::prelude::*;

use crate::{Config, RoundError, DEX_CHANGE_DELAY};

/// Step 1 of replacing the external swap venue: `config.admin` schedules a new DEX program ID
/// that cannot take effect until `DEX_CHANGE_DELAY` has elapsed.
#[derive(Accounts)]
pub struct ProposeDex<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
}

/// Step 2 of replacing the external swap venue: once `DEX_CHANGE_DELAY` has elapsed,
/// anyone can finalize the scheduled venue switch without requiring a program upgrade.
#[derive(Accounts)]
pub struct ApplyDex<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
}

/// Allows `config.admin` to abort a pending DEX change before it takes effect.
#[derive(Accounts)]
pub struct CancelDex<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
}

pub fn propose_dex(ctx: Context<ProposeDex>, new_dex: Pubkey) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(
        new_dex != Pubkey::default() && new_dex != config.dex_program,
        RoundError::InvalidDexProgram
    );
    let now = Clock::get()?.unix_timestamp;
    config.pending_dex = new_dex;
    config.dex_change_at = now
        .checked_add(DEX_CHANGE_DELAY)
        .ok_or(RoundError::MathOverflow)?;
    Ok(())
}

pub fn apply_dex(ctx: Context<ApplyDex>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(
        config.pending_dex != Pubkey::default(),
        RoundError::NoPendingDexChange
    );
    let now = Clock::get()?.unix_timestamp;
    require!(now >= config.dex_change_at, RoundError::TimelockNotExpired);
    config.dex_program = config.pending_dex;
    config.pending_dex = Pubkey::default();
    config.dex_change_at = 0;
    Ok(())
}

pub fn cancel_dex(ctx: Context<CancelDex>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(
        config.pending_dex != Pubkey::default(),
        RoundError::NoPendingDexChange
    );
    config.pending_dex = Pubkey::default();
    config.dex_change_at = 0;
    Ok(())
}
