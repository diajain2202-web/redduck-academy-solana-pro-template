use anchor_lang::prelude::*;

#[error_code]
pub enum RoundError {
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("The round is closed for new entries")]
    RoundClosed,
    #[msg("The round has not ended yet")]
    RoundNotEnded,
    #[msg("The round is already settled")]
    AlreadySettled,
    #[msg("The swap returned less than the minimum")]
    SlippageExceeded,
    #[msg("The settlement grace period has not ended yet")]
    GracePeriodNotEnded,
    #[msg("The settlement window has expired; players may now refund")]
    SettleWindowExpired,
    #[msg("Nothing left to refund for this entry")]
    NothingToRefund,
    #[msg("The swap venue does not match the configured DEX program")]
    WrongDexProgram,
    #[msg("Invalid DEX program address")]
    InvalidDexProgram,
    #[msg("No pending DEX venue change")]
    NoPendingDexChange,
    #[msg("The DEX change timelock has not expired yet")]
    TimelockNotExpired,
}
