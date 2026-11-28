use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

pub mod error;
pub mod instructions;
pub mod state;
#[cfg(feature = "legacy-test")]
pub mod sysvar;

pub use error::*;
pub use instructions::*;
pub use state::*;

declare_id!("GfxMGdUbRtXDtG8fx2HGLoHhDjpa9syxZPvtefw7yksq");

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub depositor: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = depositor)]
    pub depositor_tokens: Account<'info, TokenAccount>,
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

#[cfg(feature = "legacy-test")]
#[derive(Accounts)]
pub struct LegacyWithdraw<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub allowlist: Account<'info, Allowlist>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub recipient_tokens: Account<'info, TokenAccount>,
    /// CHECK: deliberately unchecked to reproduce the vulnerable instruction in tests.
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[cfg(feature = "legacy-test")]
#[derive(Accounts)]
pub struct LegacyCreateAllowlist<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = 8 + Allowlist::INIT_SPACE)]
    pub allowlist: Account<'info, Allowlist>,
    pub system_program: Program<'info, System>,
}

#[cfg(feature = "legacy-test")]
#[account]
#[derive(InitSpace)]
pub struct Allowlist {
    pub authority: Pubkey,
    #[max_len(4)]
    pub keys: Vec<Pubkey>,
}

#[program]
pub mod oracle_vault {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, oracle_keys: Vec<Pubkey>) -> Result<()> {
        instructions::initialize(ctx, oracle_keys)
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.depositor_tokens.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.depositor.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.mint.decimals,
        )
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        instructions::withdraw(ctx, amount)
    }

    #[cfg(feature = "legacy-test")]
    pub fn legacy_withdraw(ctx: Context<LegacyWithdraw>, amount: u64) -> Result<()> {
        let signature_check = crate::sysvar::load_instruction_unchecked(
            0,
            &ctx.accounts.instructions.to_account_info(),
        )?;
        let signed = instructions::withdraw::parse_ed25519(&signature_check)?;
        require!(
            ctx.accounts.allowlist.keys.contains(&signed.pubkey),
            VaultError::KeyNotAllowed
        );
        let expected = instructions::withdraw::withdrawal_message(
            &ctx.accounts.vault.key(),
            &ctx.accounts.recipient_tokens.key(),
            amount,
        );
        require!(signed.message == expected, VaultError::MessageMismatch);

        let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.recipient_tokens.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )
    }

    #[cfg(feature = "legacy-test")]
    pub fn legacy_create_allowlist(
        ctx: Context<LegacyCreateAllowlist>,
        keys: Vec<Pubkey>,
    ) -> Result<()> {
        require!(keys.len() <= 4, VaultError::TooManyKeys);
        ctx.accounts.allowlist.set_inner(Allowlist {
            authority: ctx.accounts.authority.key(),
            keys,
        });
        Ok(())
    }
}
