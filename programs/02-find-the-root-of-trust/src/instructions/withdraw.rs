use anchor_lang::prelude::*;
use anchor_lang::solana_program::ed25519_program;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::sysvar::instructions::{
    load_current_index_checked, load_instruction_at_checked, ID as INSTRUCTIONS_SYSVAR_ID,
};
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::{Config, VaultError};

pub(crate) struct Ed25519Signed {
    pub(crate) pubkey: Pubkey,
    pub(crate) message: Vec<u8>,
}

pub(crate) fn parse_ed25519(ix: &Instruction) -> Result<Ed25519Signed> {
    require_keys_eq!(ix.program_id, ed25519_program::ID, VaultError::NotEd25519);
    let data = &ix.data;
    require!(
        data.len() >= 16 && data[0] == 1,
        VaultError::MalformedEd25519
    );
    let u16_at = |index: usize| u16::from_le_bytes([data[index], data[index + 1]]) as usize;
    let (signature_instruction, public_key_offset, public_key_instruction) =
        (u16_at(4), u16_at(6), u16_at(8));
    let (message_offset, message_size, message_instruction) = (u16_at(10), u16_at(12), u16_at(14));
    require!(
        signature_instruction == 0xffff
            && public_key_instruction == 0xffff
            && message_instruction == 0xffff,
        VaultError::MalformedEd25519
    );
    require!(
        data.len() >= public_key_offset + 32 && data.len() >= message_offset + message_size,
        VaultError::MalformedEd25519
    );
    let mut pubkey = [0u8; 32];
    pubkey.copy_from_slice(&data[public_key_offset..public_key_offset + 32]);
    Ok(Ed25519Signed {
        pubkey: Pubkey::from(pubkey),
        message: data[message_offset..message_offset + message_size].to_vec(),
    })
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        seeds = [b"vault"],
        bump,
        token::mint = mint,
        token::authority = config,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub recipient_tokens: Account<'info, TokenAccount>,
    /// CHECK: constrained to the canonical instructions sysvar before it is read.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// The message an oracle signs for one withdrawal: vault, recipient token account, amount.
pub fn withdrawal_message(vault: &Pubkey, recipient_tokens: &Pubkey, amount: u64) -> Vec<u8> {
    let mut message = Vec::with_capacity(72);
    message.extend_from_slice(vault.as_ref());
    message.extend_from_slice(recipient_tokens.as_ref());
    message.extend_from_slice(&amount.to_le_bytes());
    message
}

pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
    let instructions_account = ctx.accounts.instructions.to_account_info();
    let current_index = load_current_index_checked(&instructions_account)
        .map_err(|_| error!(VaultError::MalformedSysvar))?;
    require!(current_index > 0, VaultError::NotEd25519);
    let signature_check =
        load_instruction_at_checked((current_index - 1) as usize, &instructions_account)
            .map_err(|_| error!(VaultError::MalformedSysvar))?;
    let signed = parse_ed25519(&signature_check)?;
    require!(
        ctx.accounts.config.oracle_keys.contains(&signed.pubkey),
        VaultError::KeyNotAllowed
    );
    let expected = withdrawal_message(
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
