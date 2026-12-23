//! A home-grown subset of the Solana SDK, as used where the real one does not compile.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pubkey(pub [u8; 32]);

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SolHash(pub [u8; 32]);

#[derive(Clone, Debug)]
pub struct SolInstruction {
    pub program_id: Pubkey,
    pub data: Vec<u8>,
}

pub struct SolMessage {
    pub payer: Option<Pubkey>,
    pub recent_blockhash: SolHash,
    pub instructions: Vec<SolInstruction>,
}

impl SolMessage {
    pub fn new(instructions: &[SolInstruction], payer: Option<Pubkey>, blockhash: Option<SolHash>) -> Self {
        SolMessage { payer, recent_blockhash: blockhash.unwrap_or(SolHash([0; 32])), instructions: instructions.to_vec() }
    }
}

pub struct SystemProgramInstruction;

impl SystemProgramInstruction {
    pub fn advance_nonce_account(_account: &Pubkey, _authority: &Pubkey) -> SolInstruction {
        SolInstruction { program_id: Pubkey([0; 32]), data: vec![4, 0, 0, 0] }
    }
}
