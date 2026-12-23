use anyhow::{Result, anyhow};
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::{VersionedMessage, v0};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use vector_signer::NonceAccount;

/// Stored until the relayer needs it. The nonce is Vector's, not a durable nonce.
pub struct StoredApproval {
    pub nonce_account: Pubkey,
    pub nonce: [u8; 32],
    pub signature: Vec<u8>,
    pub valid_until: u64,
}

/// Whether the approval can still land: anyone may have moved the nonce since it was signed.
pub fn is_current(account: &NonceAccount, approval: &StoredApproval) -> bool {
    account.nonce == approval.nonce
}

pub fn relay(client: &RpcClient, relayer: &Keypair, approval: &StoredApproval, instructions: &[Instruction]) -> Result<()> {
    if client.get_slot()? > approval.valid_until {
        return Err(anyhow!("approval expired"));
    }
    let blockhash = client.get_latest_blockhash()?;
    let message = v0::Message::try_compile(&relayer.pubkey(), instructions, &[], blockhash)?;
    let tx = VersionedTransaction::try_new(VersionedMessage::V0(message), &[relayer])?;
    client.send_and_confirm_transaction(&tx)?;
    Ok(())
}
