import { assert } from "chai";
import { BN } from "@coral-xyz/anchor";
import {
  Ed25519Program,
  Keypair,
  LAMPORTS_PER_SOL,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";

import {
  expectReverted,
  getTime,
  oneToken,
  sendIxs,
  toBN,
  tokenBalance,
} from "../helpers";
import { MAX_PRICE_AGE, RewardsFixture, setupRewards } from "./fixture";
import { accrue, buy, claim } from "./actions";

const signedPriceMessage = (price: BN, publishTime: BN) =>
  Buffer.concat([
    price.toArrayLike(Buffer, "le", 8),
    publishTime.toArrayLike(Buffer, "le", 8),
  ]);

const submitSignedPrice = async (
  env: RewardsFixture,
  price: BN,
  publishTime: BN,
  oracle: Keypair,
) => {
  const message = signedPriceMessage(price, publishTime);
  const ed25519Instruction = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: oracle.secretKey,
    message,
  });
  const setPriceInstruction = await env.program.methods
    .setPrice()
    .accountsPartial({
      caller: env.stranger.publicKey,
      config: env.config,
      instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
    })
    .instruction();

  await sendIxs(
    env.context,
    [env.stranger],
    ed25519Instruction,
    setPriceInstruction,
  );
};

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
      env.oracle.publicKey.toBase58(),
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
    const price = toBN(LAMPORTS_PER_SOL / 100);
    const publishTime = new BN((await getTime(env.context)).toString());
    await submitSignedPrice(env, price, publishTime, env.oracle);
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
      submitSignedPrice(
        env,
        toBN(LAMPORTS_PER_SOL / 100),
        staleTime,
        env.oracle,
      ),
    );
  });

  it("rejects a valid price message signed by a non-oracle key", async () => {
    const wrongOracle = Keypair.generate();
    const publishTime = new BN((await getTime(env.context)).toString());
    await expectReverted(
      { revertedWith: { message: "0x1774" } },
      submitSignedPrice(
        env,
        toBN(LAMPORTS_PER_SOL / 100),
        publishTime,
        wrongOracle,
      ),
    );
  });
});
