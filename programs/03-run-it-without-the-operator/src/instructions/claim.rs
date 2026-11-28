use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::{Config, RewardsError, User};

const CLAIM_FEE_BPS: u64 = 100;
const BPS_DENOMINATOR: u64 = 10_000;
const MAX_CLAIM_FEE_TOKENS: u64 = 1;

/// Anyone may trigger payment, but the accrued reward always goes to its owner.
#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"user", user.owner.as_ref()], bump = user.bump)]
    pub user: Account<'info, User>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = user.owner)]
    pub user_tokens: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::authority = caller)]
    pub caller_tokens: Account<'info, TokenAccount>,
    #[account(
        mut,
        seeds = [b"vault"],
        bump,
        token::mint = mint,
        token::authority = config,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn claim(ctx: Context<Claim>) -> Result<()> {
    let amount = ctx.accounts.user.pending;
    require!(amount > 0, RewardsError::NothingToPay);

    let fee_cap = MAX_CLAIM_FEE_TOKENS
        .checked_mul(
            10u64
                .checked_pow(ctx.accounts.mint.decimals.into())
                .ok_or(RewardsError::MathOverflow)?,
        )
        .ok_or(RewardsError::MathOverflow)?;
    let proportional_fee =
        ((amount as u128) * (CLAIM_FEE_BPS as u128) / (BPS_DENOMINATOR as u128)) as u64;
    let fee = proportional_fee.min(fee_cap);
    let user_amount = amount.checked_sub(fee).ok_or(RewardsError::MathOverflow)?;

    // State is updated before CPIs; transaction atomicity restores it if either transfer fails.
    ctx.accounts.user.pending = 0;
    let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
    if user_amount > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.user_tokens.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            user_amount,
            ctx.accounts.mint.decimals,
        )?;
    }
    if fee > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.caller_tokens.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            fee,
            ctx.accounts.mint.decimals,
        )?;
    }
    Ok(())
}
