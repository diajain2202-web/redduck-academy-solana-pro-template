use anchor_lang::prelude::*;

#[error_code]
pub enum RewardsError {
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Nothing to pay")]
    NothingToPay,
    #[msg("The configured oracle key must not be the default key")]
    InvalidOracle,
    #[msg("The maximum price age must be greater than zero")]
    InvalidMaxPriceAge,
    #[msg("The oracle key does not match the configured oracle")]
    WrongOracle,
    #[msg("The signed price message is malformed or does not match its format")]
    MalformedPriceMessage,
    #[msg("The signed price must be greater than zero")]
    InvalidPrice,
    #[msg("The price timestamp cannot be in the future")]
    FuturePrice,
    #[msg("The price is too old to trade on")]
    StalePrice,
    #[msg("The instruction before this one is not an Ed25519 signature check")]
    NotEd25519,
    #[msg("The Ed25519 instruction has an unexpected layout")]
    MalformedEd25519,
}
