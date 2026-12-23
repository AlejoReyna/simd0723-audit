use std::error::Error;

use clap::ArgMatches;
use solana_commitment_config::CommitmentConfig;
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_nonce::state::Data;
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_nonce_utils::blockhash_query::{BlockhashQuery, Source};
use solana_system_interface::instruction::advance_nonce_account;
use solana_transaction::{Transaction, versioned::VersionedTransaction};

/// Written to disk by the online machine and read by the signer.
pub struct SigningRequest { //~ HIGH `SigningRequest`
    pub nonce_account: Pubkey,
    pub nonce_authority: Pubkey,
    pub message: Vec<u8>,
}

pub enum Outbox {
    Online { signature: String },
    Offline { nonce_account: Pubkey, nonce: Hash }, //~ HIGH `Offline`
}

pub fn resolve(client: &RpcClient, hash: Option<Hash>, sign_only: bool, nonce_account: Option<Pubkey>) -> Result<Hash, Box<dyn Error>> {
    let query = BlockhashQuery::new(hash, sign_only, nonce_account); //~ HIGH `BlockhashQuery::new` can resolve the transaction blockhash from a nonce account
    query.get_blockhash(client, CommitmentConfig::confirmed())
}

pub fn resolve_online(client: &RpcClient, hash: Hash) -> Result<Hash, Box<dyn Error>> {
    BlockhashQuery::new(Some(hash), false, None).get_blockhash(client, CommitmentConfig::confirmed())
}

/// Takes its nonce account from the `--nonce` option.
pub fn query_from(matches: &ArgMatches<'_>) -> BlockhashQuery {
    BlockhashQuery::new_from_matches(matches) //~ HIGH `BlockhashQuery::new_from_matches` can resolve the transaction blockhash from a nonce account
}

pub fn source_for(nonce_account: Pubkey) -> Source {
    Source::NonceAccount(nonce_account) //~ HIGH `Source::NonceAccount` can resolve
}

pub fn needs_long_retry(tx: &VersionedTransaction) -> bool {
    tx.uses_durable_nonce() //~ HIGH `uses_durable_nonce` identifies durable nonce transactions
}

pub fn preflight(client: &RpcClient, payer: &Pubkey, nonce_account: &Pubkey, instructions: Vec<Instruction>, nonce_hash: Hash) -> bool {
    let mut message = Message::new_with_nonce(instructions, Some(payer), nonce_account, payer); //~ CRITICAL AdvanceNonceAccount as instruction 0
    message.recent_blockhash = nonce_hash; //~ CRITICAL durable nonce value is used as the blockhash
    let tx = Transaction::new_unsigned(message);
    client.simulate_transaction(&tx).is_ok_and(|response| response.value.err.is_none()) //~ HIGH simulates a durable nonce transaction
}

pub fn submit(client: &RpcClient, tx: &Transaction, is_nonce_tx: bool) -> bool {
    if is_nonce_tx { //~ HIGH branches on whether the transaction uses a durable nonce
        return client.send_transaction(tx).is_ok();
    }
    client.send_and_confirm_transaction(tx).is_ok()
}

/// The caller picks the blockhash, so this alone cannot tell a durable nonce transaction from an ordinary one.
pub fn with_advance(nonce_account: &Pubkey, authority: &Keypair, mut rest: Vec<Instruction>) -> Vec<Instruction> {
    use solana_signer::Signer;
    let mut instructions = vec![advance_nonce_account(nonce_account, &authority.pubkey())]; //~ HIGH its blockhash is not visible here
    instructions.append(&mut rest);
    instructions
}

pub struct Draft {
    pub instructions: Vec<Instruction>,
}

/// Nothing goes in front of the advance in either of these.
pub fn draft(nonce_account: &Pubkey, authority: &Pubkey, transfer: Instruction) -> Draft {
    Draft { instructions: vec![advance_nonce_account(nonce_account, authority), transfer] } //~ HIGH its blockhash is not visible here
}

pub fn queue(nonce_account: &Pubkey, authority: &Pubkey, transfers: Vec<Instruction>, outbox: &mut Vec<Vec<u8>>) {
    let advance = advance_nonce_account(nonce_account, authority); //~ HIGH its blockhash is not visible here
    for instruction in [advance].into_iter().chain(transfers) {
        outbox.push(instruction.data);
    }
}

/// Whether something already signed can still land.
pub fn is_pending(stored: &Data, signed: &Transaction) -> bool { //~ INFO `nonce::Data`
    stored.blockhash() == signed.message.recent_blockhash //~ HIGH compares the stored nonce
}
