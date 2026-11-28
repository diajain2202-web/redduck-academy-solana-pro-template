import { BN } from "@coral-xyz/anchor";
import {
  Ed25519Program,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";

import { getTime, sendIxs } from "../helpers";
import { RewardsFixture } from "./fixture";

export const accrue = async (
  env: RewardsFixture,
  owner: PublicKey,
  amount: BN,
) => {
  const ix = await env.program.methods
    .accrue(amount)
    .accountsPartial({ admin: env.payer.publicKey, owner })
    .instruction();
  await sendIxs(env.context, [env.payer], ix);
};

export const claim = async (
  env: RewardsFixture,
  caller: Keypair,
  owner: PublicKey,
  ownerTokens: PublicKey,
  callerTokens: PublicKey,
) => {
  const ix = await env.program.methods
    .claim()
    .accountsPartial({
      caller: caller.publicKey,
      config: env.config,
      user: env.userAccount(owner),
      mint: env.mint,
      userTokens: ownerTokens,
      callerTokens,
      vault: env.vault,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  await sendIxs(env.context, [caller], ix);
};

export const setPrice = async (
  env: RewardsFixture,
  price: BN,
  caller: Keypair = env.stranger,
  publishTime?: BN,
  oracle: Keypair = env.oracle,
) => {
  const timestamp =
    publishTime ?? new BN((await getTime(env.context)).toString());
  const message = Buffer.concat([
    price.toArrayLike(Buffer, "le", 8),
    timestamp.toArrayLike(Buffer, "le", 8),
  ]);
  const signatureCheck = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: oracle.secretKey,
    message,
  });
  const ix = await env.program.methods
    .setPrice()
    .accountsPartial({
      caller: caller.publicKey,
      config: env.config,
      instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
    })
    .instruction();
  await sendIxs(env.context, [caller], signatureCheck, ix);
};

export const buy = async (
  env: RewardsFixture,
  buyer: Keypair,
  buyerTokens: PublicKey,
  lamports: BN,
) => {
  const ix = await env.program.methods
    .buy(lamports)
    .accountsPartial({
      buyer: buyer.publicKey,
      config: env.config,
      mint: env.mint,
      buyerTokens,
      vault: env.vault,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  await sendIxs(env.context, [buyer], ix);
};
