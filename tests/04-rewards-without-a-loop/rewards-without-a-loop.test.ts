import { assert } from "chai";

import { expectReverted, oneToken, toBN, tokenBalance } from "../helpers";
import { PoolFixture, setupPool } from "./fixture";
import { addRewards, claim, stake, unstake } from "./actions";

describe("04-rewards-without-a-loop", () => {
  let env: PoolFixture;

  beforeEach(async () => {
    env = await setupPool();
  });

  it("splits a reward between three stakers in proportion to their stake", async () => {
    const [a, b, c] = env.stakers;
    await stake(env, a, oneToken().muln(100));
    await stake(env, b, oneToken().muln(300));
    await stake(env, c, oneToken().muln(600));
    const before = await Promise.all(
      env.stakers.map((s) => tokenBalance(env.context, s.tokens)),
    );

    await addRewards(env, oneToken().muln(100));
    await claim(env, a);
    await claim(env, b);
    await claim(env, c);

    const after = await Promise.all(
      env.stakers.map((s) => tokenBalance(env.context, s.tokens)),
    );
    assert.equal(
      (after[0] - before[0]).toString(),
      oneToken().muln(10).toString(),
    );
    assert.equal(
      (after[1] - before[1]).toString(),
      oneToken().muln(30).toString(),
    );
    assert.equal(
      (after[2] - before[2]).toString(),
      oneToken().muln(60).toString(),
    );
  });

  it("rejects adding rewards when nothing is staked", async () => {
    await expectReverted(
      { revertedWith: { message: "0x1772" } },
      addRewards(env, oneToken().muln(10), []),
    );
    assert.equal((await tokenBalance(env.context, env.vault)).toString(), "0");
  });

  it("distributes rewards without remaining accounts and preserves small rewards on large stakes", async () => {
    const [a] = env.stakers;
    await stake(env, a, oneToken().muln(10_000));
    const before = await tokenBalance(env.context, a.tokens);

    // Pass no staker remaining accounts at all; 10 base units on 10^10 staked base units.
    await addRewards(env, toBN(10), []);
    await claim(env, a);

    const after = await tokenBalance(env.context, a.tokens);
    assert.equal((after - before).toString(), "10");
  });

  it("pays three stakers the exact right amount across interleaved rewards regardless of claim order", async () => {
    const [a, b, c] = env.stakers;
    const before = await Promise.all(
      env.stakers.map((s) => tokenBalance(env.context, s.tokens)),
    );

    // Round 1: only `a` is staked (100) -> gets all 60
    await stake(env, a, oneToken().muln(100));
    await addRewards(env, oneToken().muln(60), []);

    // Round 2: `b` stakes 200 (total 300) -> `a` gets 30, `b` gets 60
    await stake(env, b, oneToken().muln(200));
    await addRewards(env, oneToken().muln(90), []);

    // Round 3: `c` stakes 300 (total 600) -> `a` gets 20, `b` gets 40, `c` gets 60
    await stake(env, c, oneToken().muln(300));
    await addRewards(env, oneToken().muln(120), []);

    // Unstake principals first so balances directly equal initial + earned rewards
    await unstake(env, a, oneToken().muln(100));
    await unstake(env, b, oneToken().muln(200));
    await unstake(env, c, oneToken().muln(300));

    // Claim in reverse order: c -> b -> a
    await claim(env, c);
    await claim(env, b);
    await claim(env, a);

    // Second claim pays nothing
    await claim(env, a);

    const after = await Promise.all(
      env.stakers.map((s) => tokenBalance(env.context, s.tokens)),
    );
    assert.equal(
      (after[0] - before[0]).toString(),
      oneToken().muln(110).toString(),
    );
    assert.equal(
      (after[1] - before[1]).toString(),
      oneToken().muln(100).toString(),
    );
    assert.equal(
      (after[2] - before[2]).toString(),
      oneToken().muln(60).toString(),
    );
  });

  it("does not change previously owed rewards when a staker deposits more", async () => {
    const [a, b] = env.stakers;
    await stake(env, a, oneToken().muln(100));
    await stake(env, b, oneToken().muln(100));

    // 100 rewards split 50/50 -> `a` owes 50, `b` owes 50
    await addRewards(env, oneToken().muln(100), []);

    // `a` deposits 300 more (now 400 vs `b`'s 100)
    await stake(env, a, oneToken().muln(300));
    const beforeClaimA = await tokenBalance(env.context, a.tokens);

    // Claiming right after depositing must pay only the 50 earned before the deposit
    await claim(env, a);
    const afterFirstClaimA = await tokenBalance(env.context, a.tokens);
    assert.equal(
      (afterFirstClaimA - beforeClaimA).toString(),
      oneToken().muln(50).toString(),
    );

    // Next 100 reward splits 80/20 on the updated 400/100 stakes
    await addRewards(env, oneToken().muln(100), []);
    await claim(env, a);
    await claim(env, b);

    const finalA = await tokenBalance(env.context, a.tokens);
    const finalB = await tokenBalance(env.context, b.tokens);
    assert.equal(
      (finalA - afterFirstClaimA).toString(),
      oneToken().muln(80).toString(),
    );
    // `b` started with 10,000, staked 100, and earned 50 + 20 = 70 -> 9,970
    assert.equal(finalB.toString(), oneToken().muln(9_970).toString());
  });

  it("pays an untouched staker accurately when they claim last after everyone else", async () => {
    const [a, b, c] = env.stakers;
    const beforeC = await tokenBalance(env.context, c.tokens);

    await stake(env, a, oneToken().muln(100));
    await stake(env, b, oneToken().muln(100));
    await stake(env, c, oneToken().muln(200));

    // Reward 1 (total 400): a=100, b=100, c=200
    await addRewards(env, oneToken().muln(400), []);
    await claim(env, b);
    await unstake(env, b, oneToken().muln(100));

    // Reward 2 (total 300): a=100, c=200
    await addRewards(env, oneToken().muln(300), []);
    await claim(env, a);
    await unstake(env, a, oneToken().muln(100));

    // Reward 3 (total 200): c=100
    await addRewards(env, oneToken().muln(100), []);

    // `c` was never touched until now, after `a` and `b` both claimed and exited
    await unstake(env, c, oneToken().muln(200));
    await claim(env, c);

    const afterC = await tokenBalance(env.context, c.tokens);
    assert.equal(
      (afterC - beforeC).toString(),
      oneToken().muln(500).toString(),
    );
  });
});
