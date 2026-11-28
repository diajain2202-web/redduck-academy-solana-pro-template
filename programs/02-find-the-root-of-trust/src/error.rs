use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Too many oracle keys")]
    TooManyKeys,
    #[msg("At least one oracle key is required")]
    NoOracleKeys,
    #[msg("Oracle keys must be unique")]
    DuplicateOracleKey,
    #[msg("The instruction before this one is not an Ed25519 signature check")]
    NotEd25519,
    #[msg("The instructions account has an unexpected layout")]
    MalformedSysvar,
    #[msg("The Ed25519 instruction has an unexpected layout")]
    MalformedEd25519,
    #[msg("The signer is not an authorized oracle")]
    KeyNotAllowed,
    #[msg("The signed message does not match this withdrawal")]
    MessageMismatch,
}
