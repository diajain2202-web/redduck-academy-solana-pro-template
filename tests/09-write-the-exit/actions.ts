import { BN } from "@coral-xyz/anchor";
import { AccountMeta, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";

import { sendIxs } from "../helpers";
import { Player, RoundFixture } from "./fixture";

export const openRound = async (env: RoundFixture, id: number, deadline: bigint) => {
  const ix = await env.program.methods
    .openRound(new BN(id), new BN(deadline.toString()))
    .accountsPartial({ admin: env.payer.publicKey, round: env.round(id) })
    .instruction();
  await sendIxs(env.context, [env.payer], ix);
};

export const join = async (env: RoundFixture, id: number, player: Player, amount: BN) => {
  const ix = await env.program.methods
    .join(amount)
    .accountsPartial({
      player: player.keypair.publicKey,
      round: env.round(id),
      mint: env.mint,
      playerTokens: player.tokens,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  await sendIxs(env.context, [player.keypair], ix);
};

export const joinWithSwap = async (
  env: RoundFixture,
  id: number,
  player: Player,
  dexProgram: PublicKey,
  swapData: Buffer,
  minAmount: BN,
  remainingAccounts: AccountMeta[],
) => {
  const ix = await env.program.methods
    .joinWithSwap(swapData, minAmount)
    .accountsPartial({
      player: player.keypair.publicKey,
      round: env.round(id),
      dexProgram,
    })
    .remainingAccounts(remainingAccounts)
    .instruction();
  await sendIxs(env.context, [player.keypair], ix);
};

export const settle = async (env: RoundFixture, id: number, winner: Player) => {
  const round = env.round(id);
  const ix = await env.program.methods
    .settle()
    .accountsPartial({
      executor: env.executor.publicKey,
      round,
      winnerEntry: env.entry(round, winner.keypair.publicKey),
      mint: env.mint,
      winnerTokens: winner.tokens,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  await sendIxs(env.context, [env.executor], ix);
};

export const refund = async (env: RoundFixture, id: number, player: Player) => {
  const ix = await env.program.methods
    .refund()
    .accountsPartial({
      player: player.keypair.publicKey,
      round: env.round(id),
      mint: env.mint,
      playerTokens: player.tokens,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  await sendIxs(env.context, [player.keypair], ix);
};

export const proposeDex = async (
  env: RoundFixture,
  newDex: PublicKey,
  admin: Keypair = env.payer,
) => {
  const ix = await env.program.methods
    .proposeDex(newDex)
    .accountsPartial({ admin: admin.publicKey })
    .instruction();
  await sendIxs(env.context, [admin], ix);
};

export const applyDex = async (
  env: RoundFixture,
  caller: Keypair = env.payer,
) => {
  const ix = await env.program.methods
    .applyDex()
    .accountsPartial({})
    .instruction();
  await sendIxs(env.context, [caller], ix);
};

export const cancelDex = async (
  env: RoundFixture,
  admin: Keypair = env.payer,
) => {
  const ix = await env.program.methods
    .cancelDex()
    .accountsPartial({ admin: admin.publicKey })
    .instruction();
  await sendIxs(env.context, [admin], ix);
};
