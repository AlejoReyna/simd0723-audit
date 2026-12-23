use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage, v0};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_system_interface::instruction as system_instruction;
use solana_transaction::{Transaction, versioned::VersionedTransaction};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Ordinary transactions: no `Message::new_with_nonce`, no `advance_nonce_account`.
pub fn transfer(client: &RpcClient, payer: &Keypair, to: &Pubkey) -> Result<String> {
    let instruction = system_instruction::transfer(&payer.pubkey(), to, 1);
    let recent_blockhash = client.get_latest_blockhash()?; // not a nonce
    let tx = Transaction::new_signed_with_payer(&[instruction], Some(&payer.pubkey()), &[payer], recent_blockhash);
    if let Err(error) = client.simulate_transaction(&tx) {
        eprintln!("simulation failed, and it is not about a nonce: {error}");
    }
    Ok(client.send_and_confirm_transaction(&tx)?.to_string())
}

pub fn versioned(client: &RpcClient, payer: &Keypair, instructions: &[Instruction]) -> Result<Vec<u8>> {
    let (blockhash, _last_valid) = client.get_latest_blockhash_with_commitment(client.commitment())?;
    let message = v0::Message::try_compile(&payer.pubkey(), instructions, &[], blockhash)?;
    let tx = VersionedTransaction::try_new(VersionedMessage::V0(message), &[payer])?;
    Ok(wincode::serialize(&tx)?)
}

/// The nonce goes into the instruction data, the caller's blockhash into the transaction.
pub fn with_order_nonce(payer: &Keypair, program: Pubkey, nonce: u64, blockhash: Hash) -> Transaction {
    let instruction = Instruction::new_with_bytes(program, &nonce.to_le_bytes(), vec![]);
    let message = Message::new_with_blockhash(&[instruction], Some(&payer.pubkey()), &blockhash);
    let mut tx = Transaction::new_unsigned(message);
    tx.partial_sign(&[payer], blockhash);
    tx.message.recent_blockhash = Hash::default();
    tx
}

/*
let message = Message::new_with_nonce(instructions, Some(payer), nonce_account, authority);
tx.sign(&[payer], nonce_data.blockhash());
*/
pub const NOTES: &[&str] = &[
    "Message::new_with_nonce(instructions, payer, nonce_account, authority)",
    r#"tx.message.recent_blockhash = nonce_data.blockhash();"#,
];
