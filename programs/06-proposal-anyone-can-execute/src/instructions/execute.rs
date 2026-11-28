use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;

use crate::{Config, MultisigError, Proposal};

/// Runs the stored instruction with the vault PDA as the signer. Once approved, any wallet
/// may submit this transaction without needing an admin or member signature.
#[derive(Accounts)]
pub struct Execute<'info> {
    pub executor: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"proposal", proposal.id.to_le_bytes().as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    /// CHECK: the treasury PDA that signs the stored instruction.
    #[account(seeds = [b"vault"], bump = config.vault_bump)]
    pub vault: UncheckedAccount<'info>,
}

pub fn execute<'info>(ctx: Context<'_, '_, 'info, 'info, Execute<'info>>) -> Result<()> {
    let proposal = &ctx.accounts.proposal;
    require!(!proposal.executed, MultisigError::AlreadyExecuted);
    require!(
        proposal.approvals >= ctx.accounts.config.threshold,
        MultisigError::NotApproved
    );
    let now = Clock::get()?.unix_timestamp;
    require!(now < proposal.expires_at, MultisigError::ProposalExpired);

    require!(
        ctx.remaining_accounts.len() == proposal.metas.len() + 1,
        MultisigError::AccountMismatch
    );

    let vault_key = ctx.accounts.vault.key();
    for (meta, account_info) in proposal.metas.iter().zip(ctx.remaining_accounts.iter()) {
        require_keys_eq!(
            account_info.key(),
            meta.pubkey,
            MultisigError::AccountMismatch
        );
        require!(
            account_info.is_writable == meta.is_writable,
            MultisigError::AccountMismatch
        );
        if meta.is_signer {
            require_keys_eq!(meta.pubkey, vault_key, MultisigError::AccountMismatch);
        }
        require!(!account_info.is_signer, MultisigError::AccountMismatch);
    }

    let target_program = &ctx.remaining_accounts[proposal.metas.len()];
    require_keys_eq!(
        target_program.key(),
        proposal.program_id,
        MultisigError::AccountMismatch
    );
    require!(target_program.executable, MultisigError::AccountMismatch);
    require!(
        !target_program.is_writable && !target_program.is_signer,
        MultisigError::AccountMismatch
    );

    let metas = proposal
        .metas
        .iter()
        .map(|meta| AccountMeta {
            pubkey: meta.pubkey,
            is_signer: meta.is_signer,
            is_writable: meta.is_writable,
        })
        .collect();
    let program_id = proposal.program_id;
    let data = proposal.data.clone();

    ctx.accounts.proposal.executed = true;

    let seeds: &[&[u8]] = &[b"vault", &[ctx.accounts.config.vault_bump]];
    invoke_signed(
        &Instruction {
            program_id,
            accounts: metas,
            data,
        },
        ctx.remaining_accounts,
        &[seeds],
    )?;
    Ok(())
}
