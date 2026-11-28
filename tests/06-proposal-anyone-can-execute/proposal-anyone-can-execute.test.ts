import { assert } from "chai";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram } from "@solana/web3.js";
import {
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";

import {
  expectReverted,
  getTime,
  oneToken,
  sendIxs,
  timeTravel,
  tokenBalance,
} from "../helpers";
import { MultisigFixture, setupMultisig } from "./fixture";
import {
  approve,
  cancel,
  createProposal,
  execute,
  TOKEN_PROGRAM_ID,
  treasuryTransfer,
} from "./actions";

const createFreshNonMember = async (env: MultisigFixture): Promise<Keypair> => {
  const stranger = Keypair.generate();
  await sendIxs(
    env.context,
    [env.payer],
    SystemProgram.transfer({
      fromPubkey: env.payer.publicKey,
      toPubkey: stranger.publicKey,
      lamports: LAMPORTS_PER_SOL,
    }),
  );

  const memberKeys = env.members.map((m) => m.publicKey.toBase58());
  assert.notInclude(memberKeys, stranger.publicKey.toBase58());

  const config = await env.program.account.config.fetch(env.config);
  const onChainMembers = config.members
    .slice(0, config.memberCount)
    .map((k) => k.toBase58());
  assert.notInclude(onChainMembers, stranger.publicKey.toBase58());

  return stranger;
};

describe("06-proposal-anyone-can-execute", () => {
  let env: MultisigFixture;

  beforeEach(async () => {
    env = await setupMultisig();
  });

  it("lets a freshly generated non-member execute an approved proposal with the vault PDA signing", async () => {
    const [admin, bob] = env.members;
    const stranger = await createFreshNonMember(env);
    const bobTokens = env.memberTokens(bob.publicKey);
    const transfer = treasuryTransfer(env, bobTokens, oneToken().muln(50));

    await createProposal(env, 1, bob, transfer);
    await approve(env, 1, admin);
    await approve(env, 1, bob);

    const before = await tokenBalance(env.context, bobTokens);
    await execute(env, 1, stranger, transfer);
    const after = await tokenBalance(env.context, bobTokens);

    assert.equal((after - before).toString(), oneToken().muln(50).toString());
    const proposal = await env.program.account.proposal.fetch(env.proposal(1));
    assert.isTrue(proposal.executed);
  });

  it("refuses execution when approvals are below the threshold", async () => {
    const [admin, bob] = env.members;
    const stranger = await createFreshNonMember(env);
    const bobTokens = env.memberTokens(bob.publicKey);
    const transfer = treasuryTransfer(env, bobTokens, oneToken().muln(25));

    await createProposal(env, 2, bob, transfer);
    await approve(env, 2, admin); // 1 of 2 required

    await expectReverted(
      { revertedWith: { message: "0x1774" } },
      execute(env, 2, stranger, transfer),
    );
    assert.equal((await tokenBalance(env.context, bobTokens)).toString(), "0");
  });

  it("refuses executing the same proposal a second time", async () => {
    const [admin, bob] = env.members;
    const stranger = await createFreshNonMember(env);
    const bobTokens = env.memberTokens(bob.publicKey);
    const transfer = treasuryTransfer(env, bobTokens, oneToken().muln(10));

    await createProposal(env, 3, bob, transfer);
    await approve(env, 3, admin);
    await approve(env, 3, bob);

    await execute(env, 3, stranger, transfer);
    assert.equal(
      (await tokenBalance(env.context, bobTokens)).toString(),
      oneToken().muln(10).toString(),
    );

    // Second execution fails with AlreadyExecuted (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      execute(env, 3, stranger, transfer),
    );
    assert.equal(
      (await tokenBalance(env.context, bobTokens)).toString(),
      oneToken().muln(10).toString(),
    );
  });

  it("refuses execution when the passed accounts or target program do not match the stored proposal", async () => {
    const [admin, bob] = env.members;
    const stranger = await createFreshNonMember(env);
    const bobTokens = env.memberTokens(bob.publicKey);
    const transfer = treasuryTransfer(env, bobTokens, oneToken().muln(40));

    await createProposal(env, 4, bob, transfer);
    await approve(env, 4, admin);
    await approve(env, 4, bob);

    // Create an attacker token account and try substituting it as the destination
    const attacker = Keypair.generate();
    const attackerTokens = getAssociatedTokenAddressSync(
      env.mint,
      attacker.publicKey,
    );
    await sendIxs(
      env.context,
      [env.payer],
      createAssociatedTokenAccountInstruction(
        env.payer.publicKey,
        attackerTokens,
        attacker.publicKey,
        env.mint,
      ),
    );

    // 1. Substituted destination pubkey -> AccountMismatch (0x1776)
    const swappedDest = [
      { pubkey: env.treasury, isSigner: false, isWritable: true },
      { pubkey: attackerTokens, isSigner: false, isWritable: true },
      { pubkey: env.vault, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ];
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      execute(env, 4, stranger, transfer, swappedDest),
    );

    // 2. Changed writability flag -> AccountMismatch (0x1776)
    const wrongWritable = [
      { pubkey: env.treasury, isSigner: false, isWritable: true },
      { pubkey: bobTokens, isSigner: false, isWritable: false },
      { pubkey: env.vault, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ];
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      execute(env, 4, stranger, transfer, wrongWritable),
    );

    // 3. Wrong target program -> AccountMismatch (0x1776)
    const wrongProgram = [
      { pubkey: env.treasury, isSigner: false, isWritable: true },
      { pubkey: bobTokens, isSigner: false, isWritable: true },
      { pubkey: env.vault, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ];
    await expectReverted(
      { revertedWith: { message: "0x1776" } },
      execute(env, 4, stranger, transfer, wrongProgram),
    );

    // Original accounts still execute cleanly
    await execute(env, 4, stranger, transfer);
    assert.equal(
      (await tokenBalance(env.context, bobTokens)).toString(),
      oneToken().muln(40).toString(),
    );
  });

  it("allows members to cancel before expiry and anyone to close after expiry, returning rent", async () => {
    const [, bob, carol] = env.members;
    const stranger = await createFreshNonMember(env);
    const bobTokens = env.memberTokens(bob.publicKey);
    const transfer = treasuryTransfer(env, bobTokens, oneToken().muln(15));

    // Proposal 5: stranger cannot cancel before expiry, but another member (`carol`) can
    await createProposal(env, 5, bob, transfer, 3600);
    await expectReverted(
      { revertedWith: { message: "0x1778" } },
      cancel(env, 5, stranger),
    );

    const carolLamportsBefore = (
      await env.context.banksClient.getAccount(carol.publicKey)
    )!.lamports;
    await cancel(env, 5, carol);
    const closedProposal5 = await env.context.banksClient.getAccount(
      env.proposal(5),
    );
    assert.isNull(closedProposal5);
    const carolLamportsAfter = (
      await env.context.banksClient.getAccount(carol.publicKey)
    )!.lamports;
    assert.isAbove(carolLamportsAfter, carolLamportsBefore);

    // Proposal 6: expires after 60s -> execution is refused and anyone (`stranger`) can close it
    await createProposal(env, 6, bob, transfer, 60);
    await approve(env, 6, env.members[0]);
    await approve(env, 6, bob);

    const now = await getTime(env.context);
    await timeTravel(env.context, now + 61n);

    // Executing past expiry is refused with ProposalExpired (0x1777)
    await expectReverted(
      { revertedWith: { message: "0x1777" } },
      execute(env, 6, stranger, transfer),
    );

    // Anyone (`stranger`) can close the expired proposal and recover its rent
    const strangerLamportsBefore = (
      await env.context.banksClient.getAccount(stranger.publicKey)
    )!.lamports;
    await cancel(env, 6, stranger);
    const closedProposal6 = await env.context.banksClient.getAccount(
      env.proposal(6),
    );
    assert.isNull(closedProposal6);
    const strangerLamportsAfter = (
      await env.context.banksClient.getAccount(stranger.publicKey)
    )!.lamports;
    assert.isAbove(strangerLamportsAfter, strangerLamportsBefore);
  });
});
