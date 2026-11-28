use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::{Pool, PoolError, Staker};

const REWARD_PRECISION: u128 = 1_000_000_000_000_000_000;

#[derive(Accounts)]
pub struct Claim<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"pool"], bump = pool.bump)]
    pub pool: Account<'info, Pool>,
    #[account(mut, seeds = [b"staker", owner.key().as_ref()], bump = staker.bump, has_one = owner)]
    pub staker: Account<'info, Staker>,
    #[account(address = pool.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_tokens: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn claim(ctx: Context<Claim>) -> Result<()> {
    let reward_per_token = ctx.accounts.pool.reward_per_token;
    let staker = &mut ctx.accounts.staker;

    let delta = reward_per_token
        .checked_sub(staker.reward_per_token_paid)
        .ok_or(PoolError::MathOverflow)?;
    let earned = if delta > 0 && staker.stake > 0 {
        let raw = delta
            .checked_mul(staker.stake as u128)
            .ok_or(PoolError::MathOverflow)?
            / REWARD_PRECISION;
        u64::try_from(raw).map_err(|_| PoolError::MathOverflow)?
    } else {
        0
    };
    staker.reward_per_token_paid = reward_per_token;

    let amount = staker
        .pending
        .checked_add(earned)
        .ok_or(PoolError::MathOverflow)?;
    staker.pending = 0;
    if amount == 0 {
        return Ok(());
    }

    let seeds: &[&[u8]] = &[b"pool", &[ctx.accounts.pool.bump]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.owner_tokens.to_account_info(),
                authority: ctx.accounts.pool.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        ctx.accounts.mint.decimals,
    )
}
