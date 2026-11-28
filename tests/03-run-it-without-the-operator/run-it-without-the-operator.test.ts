import { assert } from "chai";
import { BN } from "@coral-xyz/anchor";
import {
  Ed25519Program,
  Keypair,
  LAMPORTS_PER_SOL,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";

import {
  expectReverted,
  getTime,
  oneToken,
  processTransaction,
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

const createFreshWallet = async (env: RewardsFixture) => {
  const wallet = Keypair.generate();
  const tokens = getAssociatedTokenAddressSync(env.mint, wallet.publicKey);
  await processTransaction(
    env.context,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: env.payer.publicKey,
        toPubkey: wallet.publicKey,
        lamports: LAMPORTS_PER_SOL,
      }),
      createAssociatedTokenAccountInstruction(
        env.payer.publicKey,
        tokens,
        wallet.publicKey,
        env.mint,
      ),
    ),
    [env.payer],
  );
  return { wallet, tokens };
};

const submitSignedPrice = async (
  env: RewardsFixture,
  price: BN,
  publishTime: BN,
  oracle: Keypair,
  caller: Keypair,
) => {
  const message = signedPriceMessage(price, publishTime);
  const ed25519Instruction = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: oracle.secretKey,
    message,
  });
  const setPriceInstruction = await env.program.methods
    .setPrice()
    .accountsPartial({
      caller: caller.publicKey,
      config: env.config,
      instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
    })
    .instruction();

  await sendIxs(env.context, [caller], ed25519Instruction, setPriceInstruction);
};

describe("03-run-it-without-the-operator", () => {
  let env: RewardsFixture;

  beforeEach(async () => {
    env = await setupRewards();
  });

  it("lets a stranger claim for the user and pays the caller a capped fee", async () => {
    const { wallet: caller, tokens: callerTokens } =
      await createFreshWallet(env);
    assert.notEqual(
      caller.publicKey.toBase58(),
      env.payer.publicKey.toBase58(),
    );
    assert.notEqual(
      caller.publicKey.toBase58(),
      env.oracle.publicKey.toBase58(),
    );
    await accrue(env, env.user.publicKey, oneToken().muln(1_000));
    await claim(env, caller, env.user.publicKey, env.userTokens, callerTokens);
    assert.equal(
      (await tokenBalance(env.context, env.userTokens)).toString(),
      oneToken().muln(999).toString(),
    );
    assert.equal(
      (await tokenBalance(env.context, callerTokens)).toString(),
      oneToken().toString(),
    );
  });

  it("cannot claim the same accrued reward twice", async () => {
    const { wallet: caller, tokens: callerTokens } =
      await createFreshWallet(env);
    await accrue(env, env.user.publicKey, oneToken().muln(1_000));
    await claim(env, caller, env.user.publicKey, env.userTokens, callerTokens);
    const userBalance = await tokenBalance(env.context, env.userTokens);
    const callerBalance = await tokenBalance(env.context, callerTokens);
    await expectReverted(
      { revertedWith: { message: "0x1771" } },
      claim(env, caller, env.user.publicKey, env.userTokens, callerTokens),
    );
    assert.equal(
      (await tokenBalance(env.context, env.userTokens)).toString(),
      userBalance.toString(),
    );
    assert.equal(
      (await tokenBalance(env.context, callerTokens)).toString(),
      callerBalance.toString(),
    );
  });

  it("trades from a fresh signed oracle price without a bot transaction", async () => {
    const { wallet: caller, tokens: callerTokens } =
      await createFreshWallet(env);
    const price = toBN(LAMPORTS_PER_SOL / 100);
    const publishTime = new BN((await getTime(env.context)).toString());
    await submitSignedPrice(env, price, publishTime, env.oracle, caller);
    await buy(env, caller, callerTokens, toBN(LAMPORTS_PER_SOL / 10));
    assert.equal(
      (await tokenBalance(env.context, callerTokens)).toString(),
      oneToken().muln(10).toString(),
    );
  });

  it("rejects a signed price update older than max_price_age", async () => {
    const { wallet: caller } = await createFreshWallet(env);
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
        caller,
      ),
    );
  });

  it("rejects a valid price message signed by a non-oracle key", async () => {
    const { wallet: caller } = await createFreshWallet(env);
    const wrongOracle = Keypair.generate();
    const publishTime = new BN((await getTime(env.context)).toString());
    await expectReverted(
      { revertedWith: { message: "0x1774" } },
      submitSignedPrice(
        env,
        toBN(LAMPORTS_PER_SOL / 100),
        publishTime,
        wrongOracle,
        caller,
      ),
    );
  });

  it("keeps admin authorization on accrual, not on reward claims", async () => {
    const { wallet: caller, tokens: callerTokens } =
      await createFreshWallet(env);
    const rejectedAccrue = await env.program.methods
      .accrue(oneToken())
      .accountsPartial({
        admin: caller.publicKey,
        owner: env.user.publicKey,
      })
      .instruction();
    await expectReverted(
      { revertedWith: { message: "0x7d1" } },
      sendIxs(env.context, [caller], rejectedAccrue),
    );

    await accrue(env, env.user.publicKey, oneToken().muln(10));
    await claim(env, caller, env.user.publicKey, env.userTokens, callerTokens);
    assert.equal(
      (await tokenBalance(env.context, env.userTokens)).toString(),
      oneToken().muln(99).divn(10).toString(),
    );
  });
});
