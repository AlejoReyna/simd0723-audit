use anyhow::{Context, Result, anyhow};
use base64::{Engine, prelude::BASE64_STANDARD};
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage, v0};
use solana_nonce::{state::State, versions::Versions};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_nonce_utils as nonce_utils;
use solana_signer::Signer;
use solana_system_interface::instruction::{self as system_instruction, transfer};
use solana_transaction::{Transaction, versioned::VersionedTransaction};

/// The textbook flow: fetch the nonce, lead with the advance, sign with the nonce as blockhash.
pub fn sign_transfer(client: &RpcClient, payer: &Keypair, nonce_pubkey: &Pubkey, to: &Pubkey) -> Result<Transaction> {
    let nonce_account = nonce_utils::get_account(client, nonce_pubkey)?; //~ HIGH `nonce_utils::get_account` fetches a nonce value
    let nonce_data = nonce_utils::data_from_account(&nonce_account)?; //~ INFO `nonce_utils::data_from_account`

    let instructions = vec![
        system_instruction::advance_nonce_account(nonce_pubkey, &payer.pubkey()), //~ CRITICAL AdvanceNonceAccount as instruction 0
        transfer(&payer.pubkey(), to, 1_000),
    ];
    let mut tx = Transaction::new_with_payer(&instructions, Some(&payer.pubkey()));
    tx.try_sign(&[payer], nonce_data.blockhash())?; //~ CRITICAL durable nonce value is used as the blockhash
    Ok(tx)
}

pub fn sign_in_one_go(payer: &Keypair, nonce_pubkey: &Pubkey, nonce_hash: Hash, to: &Pubkey) -> Transaction {
    Transaction::new_signed_with_payer( //~ CRITICAL durable nonce value is used as the blockhash
        &[
            system_instruction::advance_nonce_account(nonce_pubkey, &payer.pubkey()), //~ CRITICAL AdvanceNonceAccount as instruction 0
            transfer(&payer.pubkey(), to, 1_000),
        ],
        Some(&payer.pubkey()),
        &[payer],
        nonce_hash,
    )
}

/// `new_with_nonce` prepends the advance itself.
pub fn message_for_signers(instructions: Vec<Instruction>, payer: &Pubkey, nonce_account: &Pubkey, authority: &Pubkey, nonce_hash: Hash) -> String {
    let mut message = Message::new_with_nonce(instructions, Some(payer), nonce_account, authority); //~ CRITICAL AdvanceNonceAccount as instruction 0
    message.recent_blockhash = nonce_hash; //~ CRITICAL durable nonce value is used as the blockhash
    BASE64_STANDARD.encode(message.serialize()) //~ HIGH serializes a durable nonce transaction
}

pub fn build_v0(client: &RpcClient, payer: &Keypair, nonce_pubkey: &Pubkey, instructions: &[Instruction]) -> Result<VersionedTransaction> {
    let account = client.get_account(nonce_pubkey)?;
    let versions: Versions = decode(&account.data)?; //~ INFO `nonce::Versions`
    let lifetime = match versions.state() {
        State::Initialized(data) => data.blockhash(),
        State::Uninitialized => return Err(anyhow!("not initialized")),
    };
    let message = v0::Message::try_compile(&payer.pubkey(), instructions, &[], lifetime)?; //~ CRITICAL durable nonce value is used as the blockhash
    Ok(VersionedTransaction::try_new(VersionedMessage::V0(message), &[payer])?)
}

fn decode(data: &[u8]) -> Result<Versions> { //~ INFO `nonce::Versions`
    wincode::deserialize(data).context("not a nonce account")
}

/// The nonce arrives as a plain hash; the call that passes it is where it becomes a lifetime.
fn sign_with(mut tx: Transaction, payer: &Keypair, lifetime: Hash) -> Transaction {
    tx.sign(&[payer], lifetime);
    tx
}

pub fn resign(client: &RpcClient, tx: Transaction, payer: &Keypair, nonce_pubkey: &Pubkey) -> Result<Transaction> {
    let stored = nonce_utils::get_account(client, nonce_pubkey) //~ HIGH `nonce_utils::get_account`
        .and_then(|account| nonce_utils::data_from_account(&account))? //~ INFO `nonce_utils::data_from_account`
        .blockhash();
    Ok(sign_with(tx, payer, stored)) //~ CRITICAL durable nonce value is used as the blockhash
}

pub fn resign_online(client: &RpcClient, tx: Transaction, payer: &Keypair) -> Result<Transaction> {
    Ok(sign_with(tx, payer, client.get_latest_blockhash()?))
}

pub fn retarget(tx: &mut Transaction, durable_nonce: Hash) {
    tx.message.recent_blockhash = durable_nonce; //~ CRITICAL durable nonce value is used as the blockhash
}

/// The first transaction only rotates the nonce; the second one depends on it.
pub fn rotate_then_sign(send: impl Fn(&[Instruction]), payer: &Keypair, nonce_pubkey: &Pubkey, nonce_hash: Hash, to: &Pubkey) -> Transaction {
    send(&[system_instruction::advance_nonce_account(nonce_pubkey, &payer.pubkey())]); //~ HIGH its blockhash is not visible here
    let advance = system_instruction::advance_nonce_account(nonce_pubkey, &payer.pubkey()); //~ CRITICAL AdvanceNonceAccount as instruction 0
    let instructions = [advance, transfer(&payer.pubkey(), to, 1_000)];
    Transaction::new_signed_with_payer(&instructions, Some(&payer.pubkey()), &[payer], nonce_hash) //~ CRITICAL durable nonce value is used as the blockhash
}
