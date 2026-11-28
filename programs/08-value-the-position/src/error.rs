use anchor_lang::prelude::*;

#[error_code]
pub enum MarketError {
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("The borrow limit must be below the liquidation limit")]
    InvalidParams,
    #[msg("The oracle price is older than max_price_age")]
    StalePrice,
    #[msg("The price account does not match the configured feed ID")]
    WrongFeed,
    #[msg("The oracle price must be positive")]
    InvalidPrice,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Position exceeds the maximum borrow LTV")]
    ExceedsBorrowLtv,
    #[msg("Position is still healthy and cannot be liquidated")]
    PositionHealthy,
    #[msg("Position has no debt to liquidate")]
    NothingToLiquidate,
}
