use crate::sol::{Pubkey, SolHash, SolInstruction, SolMessage, SystemProgramInstruction};

pub type DurableNonceAndAccount = (Pubkey, SolHash);

pub fn build(mut instructions: Vec<SolInstruction>, durable_nonce: DurableNonceAndAccount, authority: Pubkey) -> SolMessage {
    let mut all = vec![SystemProgramInstruction::advance_nonce_account(&durable_nonce.0, &authority)]; //~ CRITICAL AdvanceNonceAccount as instruction 0
    all.append(&mut instructions);
    SolMessage::new(&all, Some(authority), Some(durable_nonce.1.into()))
}

/** The builder is this crate's own, so without a nonce in sight there is nothing to go on. */
pub fn refresh(account: &Pubkey, authority: &Pubkey, blockhash: SolHash) -> SolMessage {
    SolMessage::new(&[SystemProgramInstruction::advance_nonce_account(account, authority)], Some(*authority), Some(blockhash))
}
