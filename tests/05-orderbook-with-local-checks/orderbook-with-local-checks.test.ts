import { assert } from "chai";

import { expectReverted, oneToken, toBN, tokenBalance } from "../helpers";
import { BookFixture, findHint, listOrders, NONE, setupBook } from "./fixture";
import { cancelOrder, placeOrder } from "./actions";

describe("05-orderbook-with-local-checks", () => {
  let env: BookFixture;

  beforeEach(async () => {
    env = await setupBook();
  });

  it("keeps the orders sorted from the highest price to the lowest", async () => {
    const [alice, bob, carol] = env.traders;
    for (const [trader, price] of [
      [alice, 10],
      [bob, 30],
      [carol, 20],
    ] as const) {
      const hint = findHint(await env.readBook(), toBN(price));
      await placeOrder(env, trader, toBN(price), oneToken(), hint);
    }

    const book = await env.readBook();
    const prices = listOrders(book).map((cell) =>
      book.cells[cell].price.toNumber(),
    );
    assert.deepEqual(prices, [30, 20, 10]);
    assert.equal(
      (await tokenBalance(env.context, env.vault)).toString(),
      oneToken().muln(3).toString(),
    );

    const bobsCell = listOrders(book)[0];
    await cancelOrder(env, bob, bobsCell);
    const after = await env.readBook();
    assert.deepEqual(
      listOrders(after).map((cell) => after.cells[cell].price.toNumber()),
      [20, 10],
    );
  });

  it("inserts accurately at the head, middle, and tail using local hints", async () => {
    const [alice, bob, carol] = env.traders;

    // Seed initial order at price 20 (cell 0)
    await placeOrder(env, alice, toBN(20), oneToken(), null);

    // Insert at head (price 40 > 20) with hint = null -> cell 1
    await placeOrder(env, bob, toBN(40), oneToken(), null);

    // Insert at tail (price 10 < 20) after cell 0 -> cell 2
    await placeOrder(env, carol, toBN(10), oneToken(), 0);

    // Insert in the middle (price 30 between 40 and 20) after cell 1 -> cell 3
    await placeOrder(env, alice, toBN(30), oneToken(), 1);

    // Equal price (30) inserts after existing 30 (cell 3) to preserve FIFO -> cell 4
    await placeOrder(env, bob, toBN(30), oneToken(), 3);

    const book = await env.readBook();
    const orderCells = listOrders(book);
    assert.deepEqual(
      orderCells.map((c) => book.cells[c].price.toNumber()),
      [40, 30, 30, 20, 10],
    );
    assert.deepEqual(orderCells, [1, 3, 4, 0, 2]);
  });

  it("refuses wrong hints across head, predecessor, successor, dead, and out-of-range cells", async () => {
    const [alice, bob, carol] = env.traders;

    // Place 30 (cell 0) and 10 (cell 1)
    await placeOrder(env, alice, toBN(30), oneToken(), null);
    await placeOrder(env, bob, toBN(10), oneToken(), 0);

    // Claiming head (null) when head is 30 and new price is 20 -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(20), oneToken(), null),
    );

    // Claiming head (null) for equal price 30 (violates FIFO) -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(30), oneToken(), null),
    );

    // Predecessor too cheap: placing 25 after cell 1 (price 10) -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(25), oneToken(), 1),
    );

    // Successor not cheaper: placing 5 after cell 0 (price 30, whose next is cell 1 at price 10) -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(5), oneToken(), 0),
    );

    // Dead cell (cell 2 has never been opened) -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(20), oneToken(), 2),
    );

    // Out-of-range cell index -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(20), oneToken(), 64),
    );
  });

  it("refuses a hint that went stale after another order landed first", async () => {
    const [alice, bob, carol] = env.traders;

    // Book starts with 30 (cell 0) -> 10 (cell 1)
    await placeOrder(env, alice, toBN(30), oneToken(), null);
    await placeOrder(env, bob, toBN(10), oneToken(), 0);

    // Carol computes hint for price 20 -> goes after cell 0
    const carolsHint = findHint(await env.readBook(), toBN(20));
    assert.equal(carolsHint, 0);

    // Before Carol's tx lands, Bob inserts price 25 after cell 0
    await placeOrder(env, bob, toBN(25), oneToken(), 0);

    // Carol's previously valid hint (0) is now stale because cell 0's next is 25 >= 20 -> BadHint (0x1775)
    await expectReverted(
      { revertedWith: { message: "0x1775" } },
      placeOrder(env, carol, toBN(20), oneToken(), carolsHint),
    );

    // Recomputing the hint off-chain gives cell 2 (price 25), which succeeds
    const freshHint = findHint(await env.readBook(), toBN(20));
    assert.equal(freshHint, 2);
    await placeOrder(env, carol, toBN(20), oneToken(), freshHint);

    const book = await env.readBook();
    assert.deepEqual(
      listOrders(book).map((c) => book.cells[c].price.toNumber()),
      [30, 25, 20, 10],
    );
  });

  it("relinks neighbors when cancelling in the middle and reuses the freed cell", async () => {
    const [alice, bob, carol] = env.traders;
    const bobBefore = await tokenBalance(env.context, bob.tokens);

    await placeOrder(env, alice, toBN(30), oneToken(), null); // cell 0
    await placeOrder(env, bob, toBN(20), oneToken().muln(5), 0); // cell 1
    await placeOrder(env, carol, toBN(10), oneToken(), 1); // cell 2

    // Cancel Bob's middle order (cell 1)
    await cancelOrder(env, bob, 1);

    // Bob's 5 locked tokens are refunded
    assert.equal(
      (await tokenBalance(env.context, bob.tokens)).toString(),
      bobBefore.toString(),
    );

    const midBook = await env.readBook();
    assert.equal(midBook.cells[1].alive, 0);
    assert.equal(midBook.freeHead, 1);
    assert.equal(midBook.cells[0].next, 2);
    assert.equal(midBook.cells[2].prev, 0);
    assert.deepEqual(
      listOrders(midBook).map((c) => midBook.cells[c].price.toNumber()),
      [30, 10],
    );

    // Inserting a new order (price 15 after cell 0) reuses freed cell 1
    await placeOrder(env, alice, toBN(15), oneToken(), 0);
    const finalBook = await env.readBook();
    assert.equal(finalBook.cells[1].alive, 1);
    assert.equal(finalBook.cells[1].price.toNumber(), 15);
    assert.deepEqual(listOrders(finalBook), [0, 1, 2]);
  });

  it("refuses new orders when all 64 cells are full and accepts again after a cancel", async () => {
    const [alice, bob] = env.traders;

    // Fill all 64 cells in descending price order (64 down to 1)
    let hint: number | null = null;
    for (let i = 0; i < 64; i++) {
      const price = 64 - i;
      await placeOrder(env, alice, toBN(price), oneToken(), hint);
      hint = i;
    }

    const fullBook = await env.readBook();
    assert.equal(fullBook.freeHead, NONE);
    assert.equal(listOrders(fullBook).length, 64);

    // 65th order fails with BookFull (0x1771)
    await expectReverted(
      { revertedWith: { message: "0x1771" } },
      placeOrder(env, bob, toBN(100), oneToken(), null),
    );

    // Cancel tail cell 63 (price 1) to free 1 slot, then Bob can insert at the head
    await cancelOrder(env, alice, 63);
    await placeOrder(env, bob, toBN(100), oneToken(), null);

    const afterBook = await env.readBook();
    assert.equal(afterBook.head, 63);
    assert.equal(afterBook.cells[63].price.toNumber(), 100);
    assert.equal(listOrders(afterBook).length, 64);
  });
});
