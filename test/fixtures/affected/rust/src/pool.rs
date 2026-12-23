use std::collections::HashMap;
use std::sync::Mutex;

use anyhow::{Context, Result};
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_nonce_utils::data_from_account;
use solana_signer::Signer;
use solana_system_interface::instruction::advance_nonce_account;
use solana_transaction::Transaction;

struct Slot {
    authority: Pubkey,
    hash: Hash,
}

/// Hands out nonce accounts, so that many transactions can wait at the same time.
pub struct NoncePool {
    client: RpcClient,
    free: Mutex<HashMap<Pubkey, Slot>>,
}

impl NoncePool {
    pub fn refill(&self, addresses: &[Pubkey]) -> Result<()> {
        let accounts = self.client.get_multiple_accounts(addresses)?;
        let mut free = self.free.lock().unwrap();
        for (address, account) in addresses.iter().zip(accounts) {
            let data = data_from_account(&account.context("not found")?)?; //~ INFO `nonce_utils::data_from_account`
            free.insert(*address, Slot { authority: data.authority, hash: data.blockhash() });
        }
        Ok(())
    }

    pub fn sign(&self, address: &Pubkey, payer: &Keypair, instructions: &[Instruction]) -> Result<Transaction> {
        let slot = self.free.lock().unwrap().remove(address).context("in use")?;
        let advance = advance_nonce_account(address, &slot.authority); //~ CRITICAL AdvanceNonceAccount as instruction 0
        let instructions: Vec<_> = std::iter::once(advance).chain(instructions.iter().cloned()).collect();
        Ok(Transaction::new_signed_with_payer(&instructions, Some(&payer.pubkey()), &[payer], slot.hash)) //~ CRITICAL durable nonce value is used as the blockhash
    }

    pub fn sign_now(&self, payer: &Keypair, instructions: &[Instruction]) -> Result<Transaction> {
        let hash = self.client.get_latest_blockhash()?;
        Ok(Transaction::new_signed_with_payer(instructions, Some(&payer.pubkey()), &[payer], hash))
    }
}
