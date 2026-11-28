import { assert } from "chai";

import {
  expectReverted,
  getTime,
  oneToken,
  timeTravel,
  tokenBalance,
} from "../helpers";
import { MAX_PRICE_AGE, MarketFixture, setupMarket } from "./fixture";
import { borrow, deposit, liquidate } from "./actions";

describe("08-value-the-position", () => {
  let env: MarketFixture;

  beforeEach(async () => {
    env = await setupMarket();
  });

  it("borrows against deposited collateral", async () => {
    await env.setPrices([150, 1], [1, 0.001]);
    await deposit(env, oneToken().muln(10));

    const before = await tokenBalance(env.context, env.payerDebt);
    await borrow(env, oneToken().muln(1_000));
    const after = await tokenBalance(env.context, env.payerDebt);

    assert.equal((after - before).toString(), oneToken().muln(1_000).toString());
    const position = await env.program.account.position.fetch(
      env.position(env.payer.publicKey),
    );
    assert.equal(position.collateral.toString(), oneToken().muln(10).toString());
    assert.equal(position.debt.toString(), oneToken().muln(1_000).toString());
  });

  it("refuses borrowing and liquidation when a price is older than max_price_age", async () => {
    await env.setPrices([150, 1], [1, 0], 0);
    await deposit(env, oneToken().muln(10));

    // Stale price (61s > MAX_PRICE_AGE=60s) -> StalePrice (0x1772)
    await env.setPrices([150, 1], [1, 0], MAX_PRICE_AGE + 1);
    await expectReverted(
      { revertedWith: { message: "0x1772" } },
      borrow(env, oneToken().muln(500)),
    );

    // Fresh price lets the borrow succeed
    await env.setPrices([150, 1], [1, 0], 0);
    await borrow(env, oneToken().muln(1_000));

    // Underwater price [80, 0], but stale -> liquidate is also refused until fresh
    await env.setPrices([80, 0], [1, 0], MAX_PRICE_AGE + 1);
    await expectReverted(
      { revertedWith: { message: "0x1772" } },
      liquidate(env, env.payer.publicKey),
    );
  });

  it("values collateral at the low end and debt at the high end when bands widen", async () => {
    await deposit(env, oneToken().muln(10));

    // With wide bands: collateral = $100 ± $20 (low = $80), debt = $1 ± $0.10 (high = $1.10).
    // At mid prices ($100 / $1), 600 debt would be 60% LTV, but worst-case LTV is
    // (600 * 1.10) / (10 * 80) = 660 / 800 = 82.5% > 75% borrow LTV -> refused (0x1776).
    await env.setPrices([100, 20], [1, 0.1]);
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      borrow(env, oneToken().muln(600)),
    );

    // Within the worst-case band limit: (540 * 1.10) / 800 = 74.25% <= 75% -> succeeds
    await borrow(env, oneToken().muln(540));
    const position = await env.program.account.position.fetch(
      env.position(env.payer.publicKey),
    );
    assert.equal(position.debt.toString(), oneToken().muln(540).toString());
  });

  it("does not lend against a short collateral price spike until it has lasted", async () => {
    await deposit(env, oneToken().muln(10));
    await env.setPrices([100, 0], [1, 0]);
    await borrow(env, oneToken().muln(500));

    // Price spikes to $200, but only 10 seconds pass (out of 300s window).
    // Market's internal average moves only to (100*290 + 200*10)/300 = $103.333333.
    const t0 = await getTime(env.context);
    await timeTravel(env.context, t0 + 10n);
    await env.setPrices([200, 0], [1, 0]);

    // Borrowing another 600 (1,100 total, 55% LTV at $200 spot, but >100% of $103.33 avg) is refused
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      borrow(env, oneToken().muln(600)),
    );

    // Once the $200 price lasts a full 300-second window, the market average catches up and allows it
    await timeTravel(env.context, t0 + 310n);
    await env.setPrices([200, 0], [1, 0]);
    await borrow(env, oneToken().muln(600));

    const position = await env.program.account.position.fetch(
      env.position(env.payer.publicKey),
    );
    assert.equal(position.debt.toString(), oneToken().muln(1_100).toString());
  });

  it("refuses both borrowing and liquidation between the two lines, then liquidates past the liquidation line", async () => {
    await deposit(env, oneToken().muln(10));
    await env.setPrices([100, 0], [1, 0]);
    // Max borrow at 75% LTV on $1,000 collateral = $750
    await borrow(env, oneToken().muln(750));

    // Collateral drops to $93.75 -> LTV = 750 / 937.5 = 80% (between 75% borrow and 85% liquidation)
    await env.setPrices([93.75, 0], [1, 0]);
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      borrow(env, oneToken()),
    );
    await expectReverted(
      { revertedWith: { message: "0x1777" } },
      liquidate(env, env.payer.publicKey),
    );

    // Collateral crashes to $85 -> LTV = 750 / 850 = 88.24% > 85% liquidation LTV.
    // Even though the market's internal average was ~$100, liquidation uses spot low ($85) and succeeds.
    await env.setPrices([85, 0], [1, 0]);
    const liqDebtBefore = await tokenBalance(env.context, env.liquidatorDebt);
    const liqCollBefore = await tokenBalance(
      env.context,
      env.liquidatorCollateral,
    );

    await liquidate(env, env.payer.publicKey);

    const liqDebtAfter = await tokenBalance(env.context, env.liquidatorDebt);
    const liqCollAfter = await tokenBalance(
      env.context,
      env.liquidatorCollateral,
    );
    assert.equal(
      (liqDebtBefore - liqDebtAfter).toString(),
      oneToken().muln(750).toString(),
    );
    assert.equal(
      (liqCollAfter - liqCollBefore).toString(),
      oneToken().muln(10).toString(),
    );

    const position = await env.program.account.position.fetch(
      env.position(env.payer.publicKey),
    );
    assert.equal(position.debt.toString(), "0");
    assert.equal(position.collateral.toString(), "0");
  });
});
