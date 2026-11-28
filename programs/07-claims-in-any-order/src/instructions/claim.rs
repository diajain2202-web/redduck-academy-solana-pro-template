use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::instructions::{
    load_current_index_checked, load_instruction_at_checked, ID as INSTRUCTIONS_SYSVAR_ID,
};
use anchor_lang::solana_program::{ed25519_program, instruction::Instruction};
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::{ClaimError, Config, Device};

struct Ed25519Signed {
    pubkey: Pubkey,
    message: Vec<u8>,
}

fn parse_ed25519(ix: &Instruction) -> Result<Ed25519Signed> {
    require_keys_eq!(ix.program_id, ed25519_program::ID, ClaimError::NotEd25519);
    let d = &ix.data;
    require!(d.len() >= 16 && d[0] == 1, ClaimError::MalformedEd25519);
    let u16_at = |i: usize| u16::from_le_bytes([d[i], d[i + 1]]) as usize;
    let (sig_ix, pk_off, pk_ix) = (u16_at(4), u16_at(6), u16_at(8));
    let (msg_off, msg_size, msg_ix) = (u16_at(10), u16_at(12), u16_at(14));
    require!(
        sig_ix == u16::MAX as usize && pk_ix == u16::MAX as usize && msg_ix == u16::MAX as usize,
        ClaimError::MalformedEd25519
    );
    let pk_end = pk_off.checked_add(32).ok_or(ClaimError::MalformedEd25519)?;
    let msg_end = msg_off
        .checked_add(msg_size)
        .ok_or(ClaimError::MalformedEd25519)?;
    require!(
        d.len() >= pk_end && d.len() >= msg_end,
        ClaimError::MalformedEd25519
    );
    let mut pubkey = [0u8; 32];
    pubkey.copy_from_slice(&d[pk_off..pk_end]);
    Ok(Ed25519Signed {
        pubkey: Pubkey::new_from_array(pubkey),
        message: d[msg_off..msg_end].to_vec(),
    })
}

/// Pays the difference between the oracle-signed cumulative `total` and `device.paid`.
/// Claims commute and are idempotent: any signed total <= `device.paid` is a no-op,
/// and `device.paid` only ever increases.
#[derive(Accounts)]
pub struct Claim<'info> {
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"device", device.owner.as_ref()], bump = device.bump)]
    pub device: Account<'info, Device>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = device.owner)]
    pub owner_tokens: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: constrained to the canonical instructions sysvar before anything is read from it.
    #[account(address = INSTRUCTIONS_SYSVAR_ID @ ClaimError::InvalidInstructionsSysvar)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// The message the oracle signs: device PDA pubkey (32 bytes) followed by cumulative total (u64 LE).
pub fn claim_message(device: &Pubkey, total: u64) -> Vec<u8> {
    let mut message = Vec::with_capacity(40);
    message.extend_from_slice(device.as_ref());
    message.extend_from_slice(&total.to_le_bytes());
    message
}

pub fn claim(ctx: Context<Claim>, total: u64) -> Result<()> {
    let instructions_account = ctx.accounts.instructions.to_account_info();
    require_keys_eq!(
        instructions_account.key(),
        INSTRUCTIONS_SYSVAR_ID,
        ClaimError::InvalidInstructionsSysvar
    );
    let current_index = load_current_index_checked(&instructions_account)
        .map_err(|_| error!(ClaimError::MalformedEd25519))?;
    require!(current_index > 0, ClaimError::NotEd25519);
    let signature_check =
        load_instruction_at_checked((current_index - 1) as usize, &instructions_account)
            .map_err(|_| error!(ClaimError::MalformedEd25519))?;
    let signed = parse_ed25519(&signature_check)?;
    require_keys_eq!(
        signed.pubkey,
        ctx.accounts.config.oracle,
        ClaimError::WrongSigner
    );
    let expected = claim_message(&ctx.accounts.device.key(), total);
    require!(signed.message == expected, ClaimError::MessageMismatch);

    let device = &mut ctx.accounts.device;
    if total <= device.paid {
        return Ok(());
    }
    let payout = total
        .checked_sub(device.paid)
        .ok_or(ClaimError::MathOverflow)?;
    device.paid = total;

    let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.bump]];
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.owner_tokens.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ),
        payout,
        ctx.accounts.mint.decimals,
    )
}
