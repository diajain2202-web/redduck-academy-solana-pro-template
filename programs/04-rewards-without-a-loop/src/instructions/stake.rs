use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::{Pool, PoolError, Staker};

const REWARD_PRECISION: u128 = 1_000_000_000_000_000_000;

#[derive(Accounts)]
pub struct Stake<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + Staker::INIT_SPACE,
        seeds = [b"staker", owner.key().as_ref()],
        bump,
    )]
    pub staker: Account<'info, Staker>,
    #[account(address = pool.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_tokens: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn stake(ctx: Context<Stake>, amount: u64) -> Result<()> {
    let reward_per_token = ctx.accounts.pool.reward_per_token;
    let staker = &mut ctx.accounts.staker;
    staker.owner = ctx.accounts.owner.key();
    staker.bump = ctx.bumps.staker;

    // Settle accrued rewards on the existing stake before increasing it.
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

    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.owner_tokens.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.mint.decimals,
    )?;

    staker.stake = staker
        .stake
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    let pool = &mut ctx.accounts.pool;
    pool.total_staked = pool
        .total_staked
        .checked_add(amount)
        .ok_or(PoolError::MathOverflow)?;
    Ok(())
}
