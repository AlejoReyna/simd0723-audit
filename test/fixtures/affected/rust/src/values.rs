//! How a nonce value can travel before it reaches a transaction.

use anyhow::Result;
use solana_commitment_config::CommitmentConfig;
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_nonce::{
    state::{Data, DurableNonce, State},
    versions::Versions,
};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_system_interface::instruction::advance_nonce_account;
use solana_transaction::Transaction;

struct Lifetime {
    hash: Hash,
    slot: u64,
}

pub fn through_struct(tx: &mut Transaction, payer: &Keypair, stored: &Data, slot: u64) -> u64 { //~ INFO `nonce::Data`
    let Lifetime { hash, slot } = Lifetime { hash: stored.blockhash(), slot };
    tx.sign(&[payer], hash); //~ CRITICAL durable nonce value is used as the blockhash
    slot
}

pub fn through_tuple(tx: &mut Transaction, payer: &Keypair, stored: &Data) -> u64 { //~ INFO `nonce::Data`
    let (hash, fee) = (stored.blockhash(), stored.get_lamports_per_signature());
    tx.sign(&[payer], hash); //~ CRITICAL durable nonce value is used as the blockhash
    fee
}

pub fn through_branches(client: &RpcClient, stored: &Data, instructions: &[Instruction]) -> Result<Message> { //~ INFO `nonce::Data`
    let hash = if client.get_health().is_ok() {
        client.get_latest_blockhash_with_commitment(CommitmentConfig::confirmed())?.0
    } else {
        stored.blockhash()
    };
    Ok(Message::new_with_blockhash(instructions, None, &hash)) //~ CRITICAL durable nonce value is used as the blockhash
}

pub fn derived(blockhash: &Hash, instructions: &[Instruction]) -> Vec<u8> {
    let next = DurableNonce::from_blockhash(blockhash); //~ INFO `nonce::DurableNonce`
    let message = Message::new_with_blockhash(instructions, None, next.as_hash()); //~ CRITICAL durable nonce value is used as the blockhash
    wincode::serialize(&message).unwrap() //~ HIGH serializes a durable nonce transaction
}

pub fn through_versions(tx: &mut Transaction, payer: &Keypair, stored: &Versions) { //~ INFO `nonce::Versions`
    let state = match stored {
        Versions::Legacy(state) | Versions::Current(state) => state,
    };
    if let State::Initialized(data) = state.as_ref() {
        tx.sign(&[payer], data.blockhash()); //~ CRITICAL durable nonce value is used as the blockhash
    }
}

/// Assembled step by step, with something else in front on one path.
pub fn assembled(nonce_account: &Pubkey, authority: &Pubkey, setup: Option<Instruction>, transfer: Instruction, nonce_hash: &Hash) -> Message {
    let mut instructions = Vec::new();
    let first = match setup {
        Some(instruction) => instruction,
        None => advance_nonce_account(nonce_account, authority), //~ CRITICAL AdvanceNonceAccount as instruction 0
    };
    instructions.push(first);
    instructions.push(transfer);
    Message::new_with_blockhash(&instructions, Some(authority), nonce_hash) //~ CRITICAL durable nonce value is used as the blockhash
}

pub struct Outbox {
    pub leading: Vec<Instruction>,
}

/// Set aside for whoever builds the transaction.
pub fn set_aside(outbox: &mut Outbox, nonce_account: &Pubkey, authority: &Pubkey) {
    outbox.leading = vec![advance_nonce_account(nonce_account, authority)]; //~ HIGH its blockhash is not visible here
}

pub trait Builder {
    fn with_nonce(self, account: &Pubkey, authority: &Pubkey) -> Self;
}

pub fn offline(builder: impl Builder, nonce_account: &Pubkey, nonce_authority: &Pubkey) -> impl Builder {
    builder.with_nonce(nonce_account, nonce_authority) //~ CRITICAL `with_nonce` gives the transaction a durable nonce lifetime
}

/// A validator's own bookkeeping: it holds the value, not a transaction that relies on it.
pub struct BlockhashQueue {
    pub last_hash: Option<Hash>,
    pub durable_nonce: Option<DurableNonce>, //~ INFO `nonce::DurableNonce`
}
