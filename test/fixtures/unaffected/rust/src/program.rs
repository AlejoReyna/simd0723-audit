use solana_account_info::AccountInfo;
use solana_cpi::invoke_signed;
use solana_instruction::Instruction;
use solana_program_error::{ProgramError, ProgramResult};
use solana_pubkey::Pubkey;

use crate::nonce::{self, State};

/// Replay protection owned by this program, in accounts of its own.
pub fn consume(program_id: &Pubkey, nonce_account: &AccountInfo, expected: u64) -> ProgramResult {
    if nonce_account.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    let mut data = nonce_account.try_borrow_mut_data()?;
    let State::Active(current) = nonce::State::read(&data) else {
        return Err(ProgramError::UninitializedAccount);
    };
    if current != expected {
        return Err(ProgramError::InvalidArgument);
    }
    nonce::advance_nonce_account(&mut data, current);
    Ok(())
}

/// "Nonce" for a PDA bump seed, as older programs call it.
pub fn sweep(program_id: &Pubkey, market: &Pubkey, instruction: &Instruction, accounts: &[AccountInfo], nonce: u8) -> ProgramResult {
    let (vault, bump_nonce) = Pubkey::find_program_address(&[market.as_ref()], program_id);
    if bump_nonce != nonce || !accounts.iter().any(|account| *account.key == vault) {
        return Err(ProgramError::InvalidSeeds);
    }
    invoke_signed(instruction, accounts, &[&[market.as_ref(), &[nonce]]])
}

pub struct Order {
    pub maker: Pubkey,
    pub nonce: u64,
    pub signature: [u8; 64],
}
