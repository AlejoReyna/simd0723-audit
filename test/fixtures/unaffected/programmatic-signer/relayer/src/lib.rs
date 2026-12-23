use anyhow::Result;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::{VersionedMessage, v1};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use spl_programmatic_signer_interface::state::Nonce;

/// Stored until the relayer needs it. The nonce is the program's, not a durable nonce.
pub struct Authorization {
    pub nonce_account: Pubkey,
    pub nonce: [u8; 32],
    pub signature: [u8; 64],
}

/// The message the authority signs offline carries the program's nonce where a blockhash would go.
pub fn execution_message(client: &RpcClient, signer_pda: &Pubkey, nonce_account: &Pubkey, instructions: &[Instruction]) -> Result<Vec<u8>> {
    let account = client.get_account(nonce_account)?;
    let nonce = Nonce::view(&account.data)?.nonce;
    let mut message = v1::Message::try_compile_with_config(signer_pda, instructions, nonce, v1::TransactionConfig::empty())?;
    message.lifetime_specifier = nonce;
    Ok(message.serialize())
}

/// The relayer pays, with a recent blockhash.
pub fn relay(client: &RpcClient, relayer: &Keypair, execute: Instruction) -> Result<()> {
    let blockhash = client.get_latest_blockhash()?;
    let message = v1::Message::try_compile_with_config(&relayer.pubkey(), &[execute], blockhash, v1::TransactionConfig::empty())?;
    let tx = VersionedTransaction::try_new(VersionedMessage::V1(message), &[relayer])?;
    client.send_and_confirm_transaction(&tx)?;
    Ok(())
}
