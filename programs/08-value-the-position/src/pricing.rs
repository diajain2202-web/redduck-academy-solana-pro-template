use anchor_lang::prelude::*;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

use crate::{Market, MarketError, AVERAGE_WINDOW_SECONDS, PRICE_DECIMALS};

pub struct Band {
    pub low: u64,
    pub mid: u64,
    pub high: u64,
}

pub fn read_band(
    update: &PriceUpdateV2,
    feed_id: &[u8; 32],
    max_age: u64,
    clock: &Clock,
) -> Result<Band> {
    require!(
        update.price_message.feed_id == *feed_id,
        MarketError::WrongFeed
    );
    let price = update
        .get_price_no_older_than(clock, max_age, feed_id)
        .map_err(|_| MarketError::StalePrice)?;
    require!(
        price.publish_time <= clock.unix_timestamp,
        MarketError::StalePrice
    );
    require!(price.price > 0, MarketError::InvalidPrice);

    let raw_mid = u64::try_from(price.price).map_err(|_| MarketError::InvalidPrice)?;
    let mid = scale(raw_mid, price.exponent)?;
    let conf = scale(price.conf, price.exponent)?;
    let low = mid.saturating_sub(conf);
    let high = mid.checked_add(conf).ok_or(MarketError::MathOverflow)?;

    Ok(Band { low, mid, high })
}

/// Updates the market's internal time-weighted moving average of the collateral price over
/// `AVERAGE_WINDOW_SECONDS` so short upward price spikes cannot be borrowed against immediately.
pub fn update_collateral_average(market: &mut Market, spot_price: u64, now: i64) -> Result<u64> {
    let updated = if market.last_price_update == 0 {
        market.last_price_update = now;
        spot_price
    } else {
        let elapsed = now.saturating_sub(market.last_price_update);
        if elapsed <= 0 {
            market.avg_collateral_price
        } else if elapsed >= AVERAGE_WINDOW_SECONDS {
            market.last_price_update = now;
            spot_price
        } else {
            market.last_price_update = now;
            let elapsed_u128 = elapsed as u128;
            let window_u128 = AVERAGE_WINDOW_SECONDS as u128;
            let remaining_u128 = window_u128 - elapsed_u128;
            let weighted = (market.avg_collateral_price as u128)
                .checked_mul(remaining_u128)
                .ok_or(MarketError::MathOverflow)?
                .checked_add(
                    (spot_price as u128)
                        .checked_mul(elapsed_u128)
                        .ok_or(MarketError::MathOverflow)?,
                )
                .ok_or(MarketError::MathOverflow)?
                / window_u128;
            u64::try_from(weighted).map_err(|_| MarketError::MathOverflow)?
        }
    };
    market.avg_collateral_price = updated;
    Ok(updated)
}

pub fn value(amount: u64, price: u64, decimals: u8) -> Result<u128> {
    Ok((amount as u128)
        .checked_mul(price as u128)
        .ok_or(MarketError::MathOverflow)?
        / 10u128.pow(decimals as u32))
}

pub fn scale(value: u64, exponent: i32) -> Result<u64> {
    let target = -(PRICE_DECIMALS as i32);
    let value = value as u128;
    let scaled = if exponent < target {
        value / 10u128.pow((target - exponent) as u32)
    } else {
        value
            .checked_mul(10u128.pow((exponent - target) as u32))
            .ok_or(MarketError::MathOverflow)?
    };
    u64::try_from(scaled).map_err(|_| MarketError::MathOverflow.into())
}
