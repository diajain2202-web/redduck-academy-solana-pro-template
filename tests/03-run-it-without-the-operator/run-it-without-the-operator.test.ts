import { assert } from "chai";
import { BN } from "@coral-xyz/anchor";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";

import {
  expectReverted,
  getTime,
  oneToken,
  toBN,
  tokenBalance,
} from "../helpers";
import { MAX_PRICE_AGE, RewardsFixture, setupRewards } from "./fixture";
import { accrue, buy, claim, setPrice } from "./actions";

describe("03-run-it-without-the-operator", () => {
  let env: RewardsFixture;

  beforeEach(async () => {
    env = await setupRewards();
  });

  it("lets a stranger claim for the user and pays the caller a capped fee", async () => {
    assert.notEqual(
      env.stranger.publicKey.toBase58(),
      env.payer.publicKey.toBase58(),
    );
    assert.notEqual(
      env.stranger.publicKey.toBase58(),
      env.bot.publicKey.toBase58(),
    );
    await accrue(env, env.user.publicKey, oneToken().muln(1_000));
    await claim(
      env,
      env.stranger,
      env.user.publicKey,
      env.userTokens,
      env.strangerTokens,
    );
    assert.equal(
      (await tokenBalance(env.context, env.userTokens)).toString(),
      oneToken().muln(999).toString(),
    );
    assert.equal(
      (await tokenBalance(env.context, env.strangerTokens)).toString(),
      oneToken().toString(),
    );
  });

  it("cannot claim the same accrued reward twice", async () => {
    await accrue(env, env.user.publicKey, oneToken().muln(1_000));
    await claim(
      env,
      env.stranger,
      env.user.publicKey,
      env.userTokens,
      env.strangerTokens,
    );
    const userBalance = await tokenBalance(env.context, env.userTokens);
    const callerBalance = await tokenBalance(env.context, env.strangerTokens);
    await expectReverted(
      { revertedWith: { message: "0x1771" } },
      claim(
        env,
        env.stranger,
        env.user.publicKey,
        env.userTokens,
        env.strangerTokens,
      ),
    );
    assert.equal(
      (await tokenBalance(env.context, env.userTokens)).toString(),
      userBalance.toString(),
    );
    assert.equal(
      (await tokenBalance(env.context, env.strangerTokens)).toString(),
      callerBalance.toString(),
    );
  });

  it("trades from a fresh signed oracle price without a bot transaction", async () => {
    // one whole token costs 0.01 SOL
    await setPrice(env, toBN(LAMPORTS_PER_SOL / 100));
    await buy(
      env,
      env.stranger,
      env.strangerTokens,
      toBN(LAMPORTS_PER_SOL / 10),
    );
    assert.equal(
      (await tokenBalance(env.context, env.strangerTokens)).toString(),
      oneToken().muln(10).toString(),
    );
  });

  it("rejects a signed price update older than max_price_age", async () => {
    const staleTime = new BN(
      ((await getTime(env.context)) - BigInt(MAX_PRICE_AGE) - 1n).toString(),
    );
    await expectReverted(
      { revertedWith: { message: "0x1778" } },
      setPrice(env, toBN(LAMPORTS_PER_SOL / 100), env.stranger, staleTime),
    );
  });
});
