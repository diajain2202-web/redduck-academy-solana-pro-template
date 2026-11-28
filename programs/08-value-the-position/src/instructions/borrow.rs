use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

use crate::{
    pricing::{read_band, update_collateral_average, value},
    Market, MarketError, Position, BPS,
};

#[derive(Accounts)]
pub struct Borrow<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"market"], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [b"position", owner.key().as_ref()],
        bump = position.bump,
        has_one = owner,
    )]
    pub position: Account<'info, Position>,
    #[account(address = market.collateral_mint)]
    pub collateral_mint: Account<'info, Mint>,
    #[account(address = market.debt_mint)]
    pub debt_mint: Account<'info, Mint>,
    #[account(mut, token::mint = debt_mint)]
    pub owner_debt: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"debt_vault"], bump)]
    pub debt_vault: Account<'info, TokenAccount>,
    pub collateral_price: Account<'info, PriceUpdateV2>,
    pub debt_price: Account<'info, PriceUpdateV2>,
    pub token_program: Program<'info, Token>,
}

pub fn borrow(ctx: Context<Borrow>, amount: u64) -> Result<()> {
    require!(amount > 0, MarketError::ZeroAmount);
    let clock = Clock::get()?;

    let collateral_band = read_band(
        &ctx.accounts.collateral_price,
        &ctx.accounts.market.collateral_feed,
        ctx.accounts.market.max_price_age,
        &clock,
    )?;
    let debt_band = read_band(
        &ctx.accounts.debt_price,
        &ctx.accounts.market.debt_feed,
        ctx.accounts.market.max_price_age,
        &clock,
    )?;

    let avg_collateral = update_collateral_average(
        &mut ctx.accounts.market,
        collateral_band.low,
        clock.unix_timestamp,
    )?;
    // Cap upward price spikes to the market's internal average, while recognizing drops immediately.
    let effective_collateral_price = collateral_band.low.min(avg_collateral);

    let new_debt = ctx
        .accounts
        .position
        .debt
        .checked_add(amount)
        .ok_or(MarketError::MathOverflow)?;
    let collateral_value = value(
        ctx.accounts.position.collateral,
        effective_collateral_price,
        ctx.accounts.collateral_mint.decimals,
    )?;
    let debt_value = value(new_debt, debt_band.high, ctx.accounts.debt_mint.decimals)?;

    let lhs = debt_value
        .checked_mul(BPS as u128)
        .ok_or(MarketError::MathOverflow)?;
    let rhs = collateral_value
        .checked_mul(ctx.accounts.market.borrow_ltv_bps as u128)
        .ok_or(MarketError::MathOverflow)?;
    require!(lhs <= rhs, MarketError::ExceedsBorrowLtv);

    ctx.accounts.position.debt = new_debt;

    let seeds: &[&[u8]] = &[b"market", &[ctx.accounts.market.bump]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.debt_vault.to_account_info(),
                mint: ctx.accounts.debt_mint.to_account_info(),
                to: ctx.accounts.owner_debt.to_account_info(),
                authority: ctx.accounts.market.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        ctx.accounts.debt_mint.decimals,
    )
}
