//! Solana 1.x, reached through a crate that re-exports it.

use poc_framework::{
    localhost_client,
    solana_client::nonce_utils,
    solana_sdk::{
        instruction::Instruction,
        pubkey::Pubkey,
        signature::Keypair,
        signer::Signer,
        system_instruction,
        transaction::Transaction,
    },
};

fn replay(payer: &Keypair, nonce_pubkey: &Pubkey, exploit: Instruction) -> Transaction {
    let client = localhost_client();
    let account = client.get_account(nonce_pubkey).unwrap();
    let state = nonce_utils::data_from_account(&account).unwrap(); //~ INFO `nonce_utils::data_from_account`
    let instructions = vec![
        system_instruction::advance_nonce_account(nonce_pubkey, &payer.pubkey()), //~ CRITICAL AdvanceNonceAccount as instruction 0
        exploit,
    ];
    Transaction::new_signed_with_payer(&instructions, Some(&payer.pubkey()), &[payer], state.blockhash) //~ CRITICAL durable nonce value is used as the blockhash
}
