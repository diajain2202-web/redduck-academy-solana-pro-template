import { assert } from "chai";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram } from "@solana/web3.js";
import { createTransferInstruction, TOKEN_PROGRAM_ID } from "@solana/spl-token";

import {
  expectReverted,
  getTime,
  oneToken,
  sendIxs,
  timeTravel,
  tokenBalance,
} from "../helpers";
import { RoundFixture, setupRounds } from "./fixture";
import {
  applyDex,
  cancelDex,
  join,
  joinWithSwap,
  openRound,
  proposeDex,
  refund,
  settle,
} from "./actions";

const SETTLE_GRACE_SECONDS = 3_600n;
const DEX_CHANGE_DELAY = 86_400n;

describe("09-write-the-exit", () => {
  let env: RoundFixture;

  beforeEach(async () => {
    env = await setupRounds();
  });

  it("pays the whole pot to the winner the executor names", async () => {
    const [alice, bob] = env.players;
    const deadline = (await getTime(env.context)) + 60n;
    await openRound(env, 1, deadline);
    await join(env, 1, alice, oneToken().muln(100));
    await join(env, 1, bob, oneToken().muln(50));

    await timeTravel(env.context, deadline);
    const before = await tokenBalance(env.context, bob.tokens);
    await settle(env, 1, bob);
    const after = await tokenBalance(env.context, bob.tokens);

    assert.equal((after - before).toString(), oneToken().muln(150).toString());
    const round = await env.program.account.round.fetch(env.round(1));
    assert.isTrue(round.settled);
  });

  it("lets players reclaim their stakes without the executor if a round goes unsettled past the grace period", async () => {
    const [alice, bob] = env.players;
    const aliceInitial = await tokenBalance(env.context, alice.tokens);
    const bobInitial = await tokenBalance(env.context, bob.tokens);

    const deadline = (await getTime(env.context)) + 60n;
    await openRound(env, 2, deadline);
    await join(env, 2, alice, oneToken().muln(100));
    await join(env, 2, bob, oneToken().muln(50));

    // At deadline (inside grace window), refund is refused with GracePeriodNotEnded (0x1775)
    await timeTravel(env.context, deadline);
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      refund(env, 2, alice),
    );

    // Once SETTLE_GRACE_SECONDS passes without settlement, executor can no longer settle (0x1776)
    // and each player can reclaim their stake and Entry rent independently
    await timeTravel(env.context, deadline + SETTLE_GRACE_SECONDS);
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      settle(env, 2, bob),
    );

    await refund(env, 2, alice);
    await refund(env, 2, bob);

    assert.equal(
      (await tokenBalance(env.context, alice.tokens)).toString(),
      aliceInitial.toString(),
    );
    assert.equal(
      (await tokenBalance(env.context, bob.tokens)).toString(),
      bobInitial.toString(),
    );
    assert.equal((await tokenBalance(env.context, env.vault)).toString(), "0");

    // Entry accounts were closed and rent returned
    assert.isNull(
      await env.context.banksClient.getAccount(
        env.entry(env.round(2), alice.keypair.publicKey),
      ),
    );
  });

  it("refuses refunding a round that was already settled", async () => {
    const [alice, bob] = env.players;
    const deadline = (await getTime(env.context)) + 60n;
    await openRound(env, 3, deadline);
    await join(env, 3, alice, oneToken().muln(100));
    await join(env, 3, bob, oneToken().muln(50));

    await timeTravel(env.context, deadline);
    await settle(env, 3, bob);

    // Even after grace period expires, AlreadySettled (0x1773) blocks double payout
    await timeTravel(env.context, deadline + SETTLE_GRACE_SECONDS + 10n);
    await expectReverted(
      { revertedWith: { message: "0x1773" } },
      refund(env, 3, alice),
    );
  });

  it("replaces the external DEX venue only after the timelock delay and allows join_with_swap on the new venue", async () => {
    const [alice, stranger] = env.players;
    const deadline = (await getTime(env.context)) + 200_000n;
    await openRound(env, 4, deadline);

    // Non-admin cannot propose a DEX change
    await expectReverted(
      { revertedWith: { message: "0x7d1" } },
      proposeDex(env, TOKEN_PROGRAM_ID, stranger.keypair),
    );

    // Admin schedules replacing the DEX with TOKEN_PROGRAM_ID (executable in test env)
    const t0 = await getTime(env.context);
    await proposeDex(env, TOKEN_PROGRAM_ID);

    const pendingConfig = await env.program.account.config.fetch(env.config);
    assert.equal(
      pendingConfig.pendingDex.toBase58(),
      TOKEN_PROGRAM_ID.toBase58(),
    );

    // Applying before DEX_CHANGE_DELAY elapses fails with TimelockNotExpired (0x177b)
    await timeTravel(env.context, t0 + DEX_CHANGE_DELAY - 1n);
    await expectReverted(
      { revertedWith: { message: "0x177b" } },
      applyDex(env),
    );

    // Calling join_with_swap with the new venue before timelock finishes fails with WrongDexProgram (0x1778)
    const transferIx = createTransferInstruction(
      alice.tokens,
      env.vault,
      alice.keypair.publicKey,
      BigInt(oneToken().muln(75).toString()),
    );
    await expectReverted(
      { revertedWith: { message: "0x1778" } },
      joinWithSwap(
        env,
        4,
        alice,
        TOKEN_PROGRAM_ID,
        Buffer.from(transferIx.data),
        oneToken().muln(75),
        transferIx.keys,
      ),
    );

    // Once DEX_CHANGE_DELAY passes, anyone (even a non-admin wallet) can apply the venue change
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
    await timeTravel(env.context, t0 + DEX_CHANGE_DELAY);
    await applyDex(env, relayer);

    const updatedConfig = await env.program.account.config.fetch(env.config);
    assert.equal(
      updatedConfig.dexProgram.toBase58(),
      TOKEN_PROGRAM_ID.toBase58(),
    );

    // Now join_with_swap succeeds with the replacement venue without any program upgrade
    await joinWithSwap(
      env,
      4,
      alice,
      TOKEN_PROGRAM_ID,
      Buffer.from(transferIx.data),
      oneToken().muln(75),
      transferIx.keys,
    );

    const round = await env.program.account.round.fetch(env.round(4));
    assert.equal(round.pot.toString(), oneToken().muln(75).toString());
    const entry = await env.program.account.entry.fetch(
      env.entry(env.round(4), alice.keypair.publicKey),
    );
    assert.equal(entry.amount.toString(), oneToken().muln(75).toString());
  });

  it("allows admin to cancel a pending DEX proposal during the timelock window", async () => {
    await proposeDex(env, TOKEN_PROGRAM_ID);
    await cancelDex(env);

    const config = await env.program.account.config.fetch(env.config);
    assert.equal(
      config.pendingDex.toBase58(),
      SystemProgram.programId.toBase58(),
    );
    assert.equal(config.dexChangeAt.toString(), "0");

    // Applying after cancel fails with NoPendingDexChange (0x177a)
    await expectReverted(
      { revertedWith: { message: "0x177a" } },
      applyDex(env),
    );
  });
});
