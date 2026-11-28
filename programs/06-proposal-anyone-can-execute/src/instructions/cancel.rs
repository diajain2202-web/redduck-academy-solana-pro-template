use anchor_lang::prelude::*;

use crate::{Config, MultisigError, Proposal};

/// Closes an unexecuted proposal and returns its rent to the caller.
/// Before expiry, only the proposer or a multisig member may cancel; at or after `expires_at`,
/// anyone may close the expired proposal.
#[derive(Accounts)]
pub struct Cancel<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [b"proposal", proposal.id.to_le_bytes().as_ref()],
        bump = proposal.bump,
        close = caller,
    )]
    pub proposal: Account<'info, Proposal>,
}

pub fn cancel(ctx: Context<Cancel>) -> Result<()> {
    let proposal = &ctx.accounts.proposal;
    require!(!proposal.executed, MultisigError::AlreadyExecuted);

    let caller = ctx.accounts.caller.key();
    let now = Clock::get()?.unix_timestamp;
    let is_authorized = caller == proposal.proposer
        || ctx.accounts.config.is_member(&caller)
        || now >= proposal.expires_at;
    require!(is_authorized, MultisigError::CannotCancel);

    Ok(())
}
