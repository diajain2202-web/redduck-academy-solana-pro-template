use anchor_lang::prelude::*;
use anchor_lang::solana_program::sysvar::instructions::{
    load_current_index_checked, load_instruction_at_checked, ID as INSTRUCTIONS_SYSVAR_ID,
};
use anchor_lang::solana_program::{ed25519_program, instruction::Instruction};

use crate::{Config, RewardsError};

struct Ed25519Signed {
    pubkey: Pubkey,
    message: Vec<u8>,
}

fn parse_ed25519(ix: &Instruction) -> Result<Ed25519Signed> {
    require_keys_eq!(ix.program_id, ed25519_program::ID, RewardsError::NotEd25519);
    let data = &ix.data;
    require!(
        data.len() >= 16 && data[0] == 1,
        RewardsError::MalformedEd25519
    );

    let u16_at = |index: usize| u16::from_le_bytes([data[index], data[index + 1]]) as usize;
    let (signature_instruction, public_key_offset, public_key_instruction) =
        (u16_at(4), u16_at(6), u16_at(8));
    let (message_offset, message_size, message_instruction) = (u16_at(10), u16_at(12), u16_at(14));
    require!(
        signature_instruction == u16::MAX as usize
            && public_key_instruction == u16::MAX as usize
            && message_instruction == u16::MAX as usize,
        RewardsError::MalformedEd25519
    );
    let public_key_end = public_key_offset
        .checked_add(32)
        .ok_or(RewardsError::MalformedEd25519)?;
    let message_end = message_offset
        .checked_add(message_size)
        .ok_or(RewardsError::MalformedEd25519)?;
    require!(
        data.len() >= public_key_end && data.len() >= message_end,
        RewardsError::MalformedEd25519
    );

    let mut pubkey = [0u8; 32];
    pubkey.copy_from_slice(&data[public_key_offset..public_key_end]);
    Ok(Ed25519Signed {
        pubkey: Pubkey::new_from_array(pubkey),
        message: data[message_offset..message_end].to_vec(),
    })
}

/// A caller supplies the oracle's signed (price, publish_time) update in the same transaction.
#[derive(Accounts)]
pub struct SetPrice<'info> {
    pub caller: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: constrained to the canonical instructions sysvar before it is read.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
}

pub fn price_message(price: u64, publish_time: i64) -> Vec<u8> {
    let mut message = Vec::with_capacity(16);
    message.extend_from_slice(&price.to_le_bytes());
    message.extend_from_slice(&publish_time.to_le_bytes());
    message
}

pub fn set_price(ctx: Context<SetPrice>) -> Result<()> {
    let instructions_account = ctx.accounts.instructions.to_account_info();
    let current_index = load_current_index_checked(&instructions_account)
        .map_err(|_| error!(RewardsError::MalformedEd25519))?;
    require!(current_index > 0, RewardsError::NotEd25519);
    let signature_check =
        load_instruction_at_checked((current_index - 1) as usize, &instructions_account)
            .map_err(|_| error!(RewardsError::MalformedEd25519))?;
    let signed = parse_ed25519(&signature_check)?;
    require_keys_eq!(
        signed.pubkey,
        ctx.accounts.config.oracle,
        RewardsError::WrongOracle
    );
    require!(
        signed.message.len() == 16,
        RewardsError::MalformedPriceMessage
    );

    let mut price_bytes = [0u8; 8];
    price_bytes.copy_from_slice(&signed.message[..8]);
    let mut time_bytes = [0u8; 8];
    time_bytes.copy_from_slice(&signed.message[8..]);
    let price = u64::from_le_bytes(price_bytes);
    let publish_time = i64::from_le_bytes(time_bytes);
    require!(price > 0, RewardsError::InvalidPrice);

    let now = Clock::get()?.unix_timestamp;
    let age = now
        .checked_sub(publish_time)
        .ok_or(RewardsError::FuturePrice)?;
    require!(age >= 0, RewardsError::FuturePrice);
    require!(
        age <= ctx.accounts.config.max_price_age,
        RewardsError::StalePrice
    );

    let config = &mut ctx.accounts.config;
    config.price = price;
    config.price_time = publish_time;
    Ok(())
}
