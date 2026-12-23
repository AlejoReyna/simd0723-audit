use solana_sdk::{
    instruction::{AccountMeta, Instruction},
    pubkey::Pubkey,
    system_instruction::*,
    system_program, sysvar,
};

/// Hand-built instructions, for crates that avoid the helpers.
pub fn advance(nonce_account: &Pubkey, authority: &Pubkey) -> Instruction {
    let accounts = vec![
        AccountMeta::new(*nonce_account, false),
        #[allow(deprecated)]
        AccountMeta::new_readonly(sysvar::recent_blockhashes::id(), false),
        AccountMeta::new_readonly(*authority, true),
    ];
    Instruction::new_with_bincode(system_program::id(), &SystemInstruction::AdvanceNonceAccount, accounts) //~ HIGH its blockhash is not visible here
}

pub fn fund(payer: &Pubkey, nonce: &Pubkey, lamports: u64) -> Vec<Instruction> {
    create_nonce_account(payer, nonce, payer, lamports) //~ INFO `create_nonce_account`
}

pub fn is_nonce_advance(instruction: &Instruction) -> bool {
    matches!(bincode::deserialize(&instruction.data), Ok(SystemInstruction::AdvanceNonceAccount)) //~ INFO `SystemInstruction::AdvanceNonceAccount`
}

pub fn label(instruction: &SystemInstruction) -> &'static str {
    match instruction {
        SystemInstruction::AdvanceNonceAccount => "advance", //~ INFO `SystemInstruction::AdvanceNonceAccount`
        SystemInstruction::WithdrawNonceAccount(_) => "withdraw", //~ INFO `SystemInstruction::WithdrawNonceAccount`
        _ => "other",
    }
}

pub fn manage(authority: Pubkey, lamports: u64) -> Vec<SystemInstruction> {
    vec![
        SystemInstruction::InitializeNonceAccount(authority), //~ INFO `SystemInstruction::InitializeNonceAccount`
        SystemInstruction::AuthorizeNonceAccount(authority), //~ INFO `SystemInstruction::AuthorizeNonceAccount`
        SystemInstruction::WithdrawNonceAccount(lamports), //~ INFO `SystemInstruction::WithdrawNonceAccount`
    ]
}
