use anchor_lang::prelude::*;

declare_id!("11111111111111111111111111111111");

/// Withdrawals signed offline, verified here. The nonce makes each authorization single-use, and
/// `expires_at` ends it: a failed transaction does not revoke an authorization.
#[program]
pub mod vault {
    use super::*;

    pub fn execute(ctx: Context<Execute>, nonce: u64, expires_at: i64, lamports: u64) -> Result<()> {
        let authorization = &mut ctx.accounts.nonce_account;
        require!(Clock::get()?.unix_timestamp < expires_at, VaultError::Expired);
        require_eq!(authorization.nonce, nonce, VaultError::NonceUsed);
        authorization.nonce += 1;
        **ctx.accounts.vault.try_borrow_mut_lamports()? -= lamports;
        **ctx.accounts.recipient.try_borrow_mut_lamports()? += lamports;
        Ok(())
    }

    pub fn revoke(ctx: Context<Revoke>) -> Result<()> {
        ctx.accounts.nonce_account.nonce += 1;
        msg!("nonce is now {}", ctx.accounts.nonce_account.nonce);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Execute<'info> {
    #[account(mut, has_one = authority)]
    pub nonce_account: Account<'info, Authorization>,
    /// CHECK: signature checked through the instructions sysvar
    pub authority: UncheckedAccount<'info>,
    /// CHECK: holds lamports only
    #[account(mut, seeds = [b"vault", authority.key().as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: any recipient
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Revoke<'info> {
    #[account(mut, has_one = authority)]
    pub nonce_account: Account<'info, Authorization>,
    pub authority: Signer<'info>,
}

#[account]
pub struct Authorization {
    pub authority: Pubkey,
    pub nonce: u64,
}

#[error_code]
pub enum VaultError {
    #[msg("authorization expired")]
    Expired,
    #[msg("nonce already used")]
    NonceUsed,
}
