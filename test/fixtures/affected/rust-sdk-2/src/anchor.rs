use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, AdvanceNonceAccount, WithdrawNonceAccount};

#[derive(Accounts)]
pub struct Recycle<'info> {
    /// CHECK: owned by the System Program
    #[account(mut)]
    pub nonce_account: UncheckedAccount<'info>,
    #[account(mut)]
    pub nonce_authority: Signer<'info>,
    /// CHECK: checked by the System Program
    pub recent_blockhashes: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
}

pub fn recycle(ctx: Context<Recycle>, lamports: u64) -> Result<()> {
    let accounts = &ctx.accounts;
    system_program::advance_nonce_account(CpiContext::new( //~ INFO AdvanceNonceAccount is unchanged by SIMD-0723
        accounts.system_program.to_account_info(),
        AdvanceNonceAccount {
            nonce: accounts.nonce_account.to_account_info(),
            authorized: accounts.nonce_authority.to_account_info(),
            recent_blockhashes: accounts.recent_blockhashes.to_account_info(),
        },
    ))?;
    system_program::withdraw_nonce_account( //~ INFO `withdraw_nonce_account`
        CpiContext::new(
            accounts.system_program.to_account_info(),
            WithdrawNonceAccount {
                nonce: accounts.nonce_account.to_account_info(),
                to: accounts.nonce_authority.to_account_info(),
                recent_blockhashes: accounts.recent_blockhashes.to_account_info(),
                rent: accounts.rent.to_account_info(),
                authorized: accounts.nonce_authority.to_account_info(),
            },
        ),
        lamports,
    )
}
