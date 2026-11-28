import { assert } from "chai";
import { createHash } from "crypto";
import {
  Ed25519Program,
  Keypair,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";

import { expectReverted, oneToken, sendIxs, tokenBalance } from "../helpers";
import { VaultFixture, setupVault } from "./fixture";
import { withdrawalMessage, withdraw } from "./actions";

const fakeInstructionsSysvar = (signer: PublicKey, message: Buffer) => {
  const ed25519Data = Buffer.alloc(112 + message.length);
  ed25519Data[0] = 1;
  ed25519Data.writeUInt16LE(0xffff, 4);
  ed25519Data.writeUInt16LE(16, 6);
  ed25519Data.writeUInt16LE(0xffff, 8);
  ed25519Data.writeUInt16LE(112, 10);
  ed25519Data.writeUInt16LE(message.length, 12);
  ed25519Data.writeUInt16LE(0xffff, 14);
  signer.toBuffer().copy(ed25519Data, 16);
  message.copy(ed25519Data, 112);

  const data = Buffer.alloc(40 + ed25519Data.length);
  data.writeUInt16LE(1, 0);
  data.writeUInt16LE(4, 2);
  data.writeUInt16LE(0, 4);
  Ed25519Program.programId.toBuffer().copy(data, 6);
  data.writeUInt16LE(ed25519Data.length, 38);
  ed25519Data.copy(data, 40);
  return data;
};

const legacyCheckAccepts = (
  sysvarData: Buffer,
  allowedKeys: PublicKey[],
  expectedMessage: Buffer,
) => {
  const instructionCount = sysvarData.readUInt16LE(0);
  const instructionOffset = sysvarData.readUInt16LE(2);
  if (instructionCount !== 1 || instructionOffset !== 4) return false;

  const instructionData = sysvarData.subarray(40);
  if (instructionData[0] !== 1) return false;
  const publicKeyOffset = instructionData.readUInt16LE(6);
  const messageOffset = instructionData.readUInt16LE(10);
  const messageSize = instructionData.readUInt16LE(12);
  if (
    instructionData.readUInt16LE(4) !== 0xffff ||
    instructionData.readUInt16LE(8) !== 0xffff ||
    instructionData.readUInt16LE(14) !== 0xffff
  ) {
    return false;
  }
  const signer = new PublicKey(
    instructionData.subarray(publicKeyOffset, publicKeyOffset + 32),
  );
  const message = instructionData.subarray(
    messageOffset,
    messageOffset + messageSize,
  );

  return (
    sysvarData.subarray(6, 38).equals(Ed25519Program.programId.toBuffer()) &&
    allowedKeys.some((key) => key.equals(signer)) &&
    message.equals(expectedMessage)
  );
};

describe("02-find-the-root-of-trust", () => {
  let env: VaultFixture;

  beforeEach(async () => {
    env = await setupVault();
  });

  it("pays out a withdrawal the oracle signed", async () => {
    const before = await tokenBalance(env.context, env.payerTokens);
    await withdraw(env, oneToken().muln(100), env.payerTokens);
    const after = await tokenBalance(env.context, env.payerTokens);

    assert.equal((after - before).toString(), oneToken().muln(100).toString());
    assert.equal(
      (await tokenBalance(env.context, env.vault)).toString(),
      oneToken().muln(900).toString(),
    );
  });

  it("reproduces the original forged-sysvar and fake-allowlist authorization", async () => {
    const attacker = Keypair.generate();
    const fakeAllowlistAddress = Keypair.generate().publicKey;
    const amount = oneToken();
    const message = withdrawalMessage(env.vault, env.payerTokens, amount);
    const forgedSysvar = fakeInstructionsSysvar(attacker.publicKey, message);
    const fakeAllowlistData = Buffer.alloc(8 + 32 + 4 + 32);
    createHash("sha256")
      .update("account:Allowlist")
      .digest()
      .copy(fakeAllowlistData, 0, 0, 8);
    env.payer.publicKey.toBuffer().copy(fakeAllowlistData, 8);
    fakeAllowlistData.writeUInt32LE(1, 40);
    attacker.publicKey.toBuffer().copy(fakeAllowlistData, 44);
    env.context.setAccount(fakeAllowlistAddress, {
      lamports: 1_000_000_000,
      data: fakeAllowlistData,
      owner: env.program.programId,
      executable: false,
    });
    const callerCreatedAllowlist = [
      new PublicKey(fakeAllowlistData.subarray(44, 76)),
    ];

    assert.isTrue(
      legacyCheckAccepts(forgedSysvar, callerCreatedAllowlist, message),
      "the original withdrawal's checks accepted the caller-controlled key and message",
    );
  });

  it("rejects a forged instructions account and caller-chosen signing key", async () => {
    const attacker = Keypair.generate();
    const fakeInstructions = Keypair.generate().publicKey;
    const amount = oneToken();
    const message = withdrawalMessage(env.vault, env.payerTokens, amount);

    env.context.setAccount(fakeInstructions, {
      lamports: 1_000_000_000,
      data: fakeInstructionsSysvar(attacker.publicKey, message),
      owner: SystemProgram.programId,
      executable: false,
    });

    const before = await tokenBalance(env.context, env.payerTokens);
    await expectReverted(
      { revertedWith: { message: "0x7dc" } },
      withdraw(env, amount, env.payerTokens, attacker, fakeInstructions),
    );
    assert.equal(
      (await tokenBalance(env.context, env.payerTokens)).toString(),
      before.toString(),
    );
  });

  it("rejects a signature from a key absent from the config root", async () => {
    const before = await tokenBalance(env.context, env.payerTokens);
    await expectReverted(
      { revertedWith: { message: "0x1777" } },
      withdraw(env, oneToken(), env.payerTokens, Keypair.generate()),
    );
    assert.equal(
      (await tokenBalance(env.context, env.payerTokens)).toString(),
      before.toString(),
    );
  });

  it("requires the same config PDA when depositing", async () => {
    const fakeConfig = Keypair.generate().publicKey;
    const configData = Buffer.alloc(8 + 32 + 32 + 1 + 4);
    createHash("sha256")
      .update("account:Config")
      .digest()
      .copy(configData, 0, 0, 8);
    env.payer.publicKey.toBuffer().copy(configData, 8);
    env.mint.toBuffer().copy(configData, 40);
    configData.writeUInt32LE(0, 73);
    env.context.setAccount(fakeConfig, {
      lamports: 1_000_000_000,
      data: configData,
      owner: env.program.programId,
      executable: false,
    });

    const depositIx = await env.program.methods
      .deposit(oneToken())
      .accountsPartial({
        depositor: env.payer.publicKey,
        config: fakeConfig,
        mint: env.mint,
        depositorTokens: env.payerTokens,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction();
    await expectReverted(
      { revertedWith: { message: "0x7d6" } },
      sendIxs(env.context, [env.payer], depositIx),
    );
  });

  it("rejects a signed message that does not match the withdrawal", async () => {
    const before = await tokenBalance(env.context, env.payerTokens);
    await expectReverted(
      { revertedWith: { message: "0x1778" } },
      withdraw(
        env,
        oneToken(),
        env.payerTokens,
        env.oracle,
        undefined,
        Buffer.from("not this withdrawal"),
      ),
    );
    assert.equal(
      (await tokenBalance(env.context, env.payerTokens)).toString(),
      before.toString(),
    );
  });
});
