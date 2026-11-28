# Solution

## The two complexities

- **Off-chain cost ($O(n)$):** Finding the insertion point requires scanning the open orders in the `Book` account (or querying an off-chain index) to locate the predecessor cell whose price is $\ge \text{price}$ and whose successor is strictly cheaper. This search runs completely on the client before constructing the transaction, consuming zero on-chain compute units.
- **On-chain cost ($O(1)$):** `place_order` performs a constant number of direct array reads and pointer updates regardless of how many orders are open in the book.
- **Why on-chain cost does not grow with the book:** `Book` is a zero-copy account (`AccountLoader<'info, Book>`) holding a fixed array of 64 `Cell` structs. Instead of deserializing the whole array or walking `next` pointers from `head`, `place_order` indexes directly into `free_head`, the caller-supplied `hint` cell, and `hint.next` (or `book.head` when `hint` is `None`), validates local inequalities, and rewires at most three `prev`/`next` links in constant time.

## The checks

1. **`book.free_head != NONE` (`BookFull`):** Ensures at least one free cell exists in the fixed 64-cell array before locking funds.
2. **When `hint == None` (inserting at the head):**
   - If `book.head != NONE`, `book.cell(book.head)` exists, has `head.alive == 1`, and satisfies `head.price < price`.
   - *Catches:* a caller trying to insert at the head when an equal-priced or higher-priced order already sits at `head` (including when another order with price $\ge \text{price}$ landed first and made a `None` hint stale, or when `head` is invalid/dead).
3. **When `hint == Some(prev_idx)` (inserting after `prev_idx`):**
   - `book.cell(prev_idx)` is `Some(prev)` (rejecting `NONE` and indices $\ge 64$): *catches* out-of-bounds or sentinel cell indices.
   - `prev.alive == 1`: *catches* hints pointing to an uninitialized or cancelled (dead) cell.
   - `prev.price >= price`: *catches* hints placed too far down the list (after an order that is strictly cheaper than the new order).
   - If `prev.next != NONE`, `book.cell(prev.next)` is `Some(next)` with `next.alive == 1` and `next.price < price`: *catches* hints placed too early in the list (before an order whose price is higher than or equal to the new order—which also catches stale hints when a competing order with price $\ge \text{price}$ was inserted right after `prev_idx` before this transaction executed, and preserves FIFO priority at equal prices).

## The fixed capacity

- **Why capacity is fixed:** Pre-allocating `[Cell; 64]` inside a single zero-copy account bounds account rent upfront, avoids dynamic `realloc` overhead, and enables $O(1)$ direct array indexing (`book.cells[i]`) and an intrusive free list without heap allocations.
- **Attack on an $O(n)$ order book:** If inserting an order walked the list on-chain, an attacker could post many cheap orders near the head so every legitimate trader has to pay $O(n)$ compute units to traverse past them, eventually hitting Solana's per-transaction compute limit and halting all order placement.
- **What stops free book-stuffing here:** Every `place_order` transfers and locks `size` tokens from `owner_tokens` into the program's `vault` via `transfer_checked`, so filling all 64 cells requires locking real token balances across 64 open orders (in addition to transaction fees) rather than spamming zero-cost entries.
