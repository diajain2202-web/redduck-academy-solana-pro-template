import { assert } from "chai";
import {
  Ed25519Program,
  Keypair,
  LAMPORTS_PER_SOL,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";

import { expectReverted, oneToken, sendIxs, tokenBalance } from "../helpers";
import { ClaimsFixture, setupClaims } from "./fixture";
import { claim, claimMessage } from "./actions";

describe("07-claims-in-any-order", () => {
  let env: ClaimsFixture;

  beforeEach(async () => {
    env = await setupClaims();
  });

  it("pays a reward the oracle signed", async () => {
    await claim(env, oneToken().muln(10));
    assert.equal(
      (await tokenBalance(env.context, env.ownerTokens)).toString(),
      oneToken().muln(10).toString(),
    );
    const device = await env.program.account.device.fetch(env.device);
    assert.equal(device.paid.toString(), oneToken().muln(10).toString());
  });

  it("reaches the exact same paid amount and balance whether older or newer total arrives first", async () => {
    const olderTotal = oneToken().muln(10);
    const newerTotal = oneToken().muln(25);

    // Run 1: older total (10) first, then newer total (25)
    await claim(env, olderTotal);
    assert.equal(
      (await tokenBalance(env.context, env.ownerTokens)).toString(),
      olderTotal.toString(),
    );
    await claim(env, newerTotal);

    const paidAfterInOrder = (
      await env.program.account.device.fetch(env.device)
    ).paid.toString();
    const balanceAfterInOrder = (
      await tokenBalance(env.context, env.ownerTokens)
    ).toString();
    const vaultAfterInOrder = (
      await tokenBalance(env.context, env.vault)
    ).toString();

    assert.equal(paidAfterInOrder, newerTotal.toString());
    assert.equal(balanceAfterInOrder, newerTotal.toString());

    // Run 2 (fresh pool/device): newer total (25) first, then older total (10)
    const envReverse = await setupClaims();
    await claim(envReverse, newerTotal);
    assert.equal(
      (
        await tokenBalance(envReverse.context, envReverse.ownerTokens)
      ).toString(),
      newerTotal.toString(),
    );

    // Sending the older total afterwards is a no-op and never lowers `paid`
    await claim(envReverse, olderTotal);

    const paidAfterReverse = (
      await envReverse.program.account.device.fetch(envReverse.device)
    ).paid.toString();
    const balanceAfterReverse = (
      await tokenBalance(envReverse.context, envReverse.ownerTokens)
    ).toString();
    const vaultAfterReverse = (
      await tokenBalance(envReverse.context, envReverse.vault)
    ).toString();

    assert.equal(paidAfterReverse, paidAfterInOrder);
    assert.equal(balanceAfterReverse, balanceAfterInOrder);
    assert.equal(vaultAfterReverse, vaultAfterInOrder);
  });

  it("is idempotent when the exact same signed claim is sent twice", async () => {
    const total = oneToken().muln(25);
    const relayer = Keypair.generate();
    await sendIxs(
      env.context,
      [env.payer],
      SystemProgram.transfer({
        fromPubkey: env.payer.publicKey,
        toPubkey: relayer.publicKey,
        lamports: LAMPORTS_PER_SOL,
      }),
    );

    await claim(env, total, relayer);
    const paidOnce = (
      await env.program.account.device.fetch(env.device)
    ).paid.toString();
    const balanceOnce = (
      await tokenBalance(env.context, env.ownerTokens)
    ).toString();
    const vaultOnce = (await tokenBalance(env.context, env.vault)).toString();

    // Replay the exact same claim a second time
    await claim(env, total, relayer);
    const paidTwice = (
      await env.program.account.device.fetch(env.device)
    ).paid.toString();
    const balanceTwice = (
      await tokenBalance(env.context, env.ownerTokens)
    ).toString();
    const vaultTwice = (await tokenBalance(env.context, env.vault)).toString();

    assert.equal(paidOnce, total.toString());
    assert.equal(balanceOnce, total.toString());
    assert.equal(paidTwice, paidOnce);
    assert.equal(balanceTwice, balanceOnce);
    assert.equal(vaultTwice, vaultOnce);
  });

  it("refuses messages signed by a non-oracle key or bound to another device", async () => {
    const fakeOracle = Keypair.generate();
    await expectReverted(
      { revertedWith: { message: "0x1774" } },
      claim(env, oneToken().muln(10), env.payer, fakeOracle),
    );

    // Valid oracle signature, but for a different device pubkey -> MessageMismatch (0x1775)
    const otherDevice = Keypair.generate().publicKey;
    const wrongDeviceSig = Ed25519Program.createInstructionWithPrivateKey({
      privateKey: env.oracle.secretKey,
      message: claimMessage(otherDevice, oneToken().muln(10)),
    });
    const wrongDeviceIx = await env.program.methods
      .claim(oneToken().muln(10))
      .accountsPartial({
        caller: env.payer.publicKey,
        device: env.device,
        mint: env.mint,
        ownerTokens: env.ownerTokens,
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      sendIxs(env.context, [env.payer], wrongDeviceSig, wrongDeviceIx),
    );

    const device = await env.program.account.device.fetch(env.device);
    assert.equal(device.paid.toString(), "0");
    assert.equal((await tokenBalance(env.context, env.ownerTokens)).toString(), "0");
  });
});
