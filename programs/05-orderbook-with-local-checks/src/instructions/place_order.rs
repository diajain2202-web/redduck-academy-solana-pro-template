use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::{Book, BookError, NONE};

#[derive(Accounts)]
pub struct PlaceOrder<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"book"], bump = book.load()?.bump)]
    pub book: AccountLoader<'info, Book>,
    #[account(address = book.load()?.mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub owner_tokens: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

/// Places an order at the position specified by `hint` (`Some(cell)` to insert after `cell`,
/// or `None` to insert at the head), validating only the local neighbors in O(1).
pub fn place_order(
    ctx: Context<PlaceOrder>,
    price: u64,
    size: u64,
    hint: Option<u16>,
) -> Result<()> {
    let after = {
        let book = ctx.accounts.book.load()?;
        require!(book.free_head != NONE, BookError::BookFull);

        match hint {
            None => {
                if book.head != NONE {
                    let head = book.cell(book.head).ok_or(BookError::BadHint)?;
                    require!(head.alive == 1, BookError::BadHint);
                    require!(head.price < price, BookError::BadHint);
                }
                NONE
            }
            Some(prev_idx) => {
                let prev = book.cell(prev_idx).ok_or(BookError::BadHint)?;
                require!(prev.alive == 1, BookError::BadHint);
                require!(prev.price >= price, BookError::BadHint);

                if prev.next != NONE {
                    let next = book.cell(prev.next).ok_or(BookError::BadHint)?;
                    require!(next.alive == 1, BookError::BadHint);
                    require!(next.price < price, BookError::BadHint);
                }
                prev_idx
            }
        }
    };

    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.owner_tokens.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ),
        size,
        ctx.accounts.mint.decimals,
    )?;

    let mut book = ctx.accounts.book.load_mut()?;
    let cell = book.free_head;
    require!(cell != NONE, BookError::BookFull);
    book.free_head = book.cells[cell as usize].next;

    link(
        &mut book,
        cell,
        after,
        ctx.accounts.owner.key(),
        price,
        size,
    );
    Ok(())
}

/// Links `cell` into the list right after `after` (or at the head when `after` is NONE).
pub fn link(book: &mut Book, cell: u16, after: u16, owner: Pubkey, price: u64, size: u64) {
    let next = if after == NONE {
        book.head
    } else {
        book.cells[after as usize].next
    };
    let c = &mut book.cells[cell as usize];
    c.owner = owner;
    c.price = price;
    c.size = size;
    c.prev = after;
    c.next = next;
    c.alive = 1;
    if after == NONE {
        book.head = cell;
    } else {
        book.cells[after as usize].next = cell;
    }
    if next != NONE {
        book.cells[next as usize].prev = cell;
    }
}
