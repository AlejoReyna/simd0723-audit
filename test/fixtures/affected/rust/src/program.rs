use solana_account_info::AccountInfo;
use solana_cpi::invoke_signed;
use solana_program_error::ProgramResult;
use solana_system_interface::instruction::{advance_nonce_account, withdraw_nonce_account};

/// A CPI never sets a transaction's lifetime, so both of these keep working.
pub fn advance_and_withdraw(accounts: &[AccountInfo], lamports: u64, seeds: &[&[u8]]) -> ProgramResult {
    let [nonce, authority, recipient, ..] = accounts else {
        return Ok(());
    };
    invoke_signed(&advance_nonce_account(nonce.key, authority.key), accounts, &[seeds])?; //~ INFO AdvanceNonceAccount is unchanged by SIMD-0723
    let instruction = withdraw_nonce_account(nonce.key, authority.key, recipient.key, lamports); //~ INFO `withdraw_nonce_account`
    invoke_signed(&instruction, accounts, &[seeds])
}
