use clap::{App, Arg, ArgMatches};
use solana_clap_utils::{
    input_parsers::pubkey_of,
    nonce::{NONCE_ARG, NonceArgs},
};
use solana_client::{nonce_utils, rpc_client::RpcClient};
use solana_sdk::{
    hash::Hash,
    instruction::Instruction,
    message::Message,
    nonce::{self, State},
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_instruction,
    transaction::Transaction,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn app<'a, 'b>() -> App<'a, 'b> {
    App::new("pay").arg(Arg::with_name("to").required(true)).nonce_args(false) //~ HIGH `nonce_args` exposes durable nonce signing to users
}

pub fn pay(client: &RpcClient, matches: &ArgMatches<'_>, payer: &Keypair, to: &Pubkey) -> Result<Transaction> {
    let nonce_account = pubkey_of(matches, NONCE_ARG.name); //~ HIGH `NONCE_ARG` exposes durable nonce signing to users
    let transfer = system_instruction::transfer(&payer.pubkey(), to, 1_000);

    if let Some(nonce_account) = nonce_account {
        let nonce_hash = stored_nonce(client, &nonce_account)?;
        let advance = system_instruction::advance_nonce_account(&nonce_account, &payer.pubkey()); //~ CRITICAL AdvanceNonceAccount as instruction 0
        let message = Message::new(&[advance, transfer], Some(&payer.pubkey()));
        return Ok(Transaction::new(&[payer], message, nonce_hash)); //~ CRITICAL durable nonce value is used as the blockhash
    }
    let message = Message::new(&[transfer], Some(&payer.pubkey()));
    Ok(Transaction::new(&[payer], message, client.get_latest_blockhash()?))
}

fn stored_nonce(client: &RpcClient, address: &Pubkey) -> Result<Hash> {
    let account = nonce_utils::get_account(client, address)?; //~ HIGH `nonce_utils::get_account` fetches a nonce value
    match nonce_utils::state_from_account(&account)? { //~ INFO `nonce_utils::state_from_account`
        nonce::State::Initialized(ref data) => Ok(data.blockhash()), //~ INFO `nonce::State`
        nonce::State::Uninitialized => Err("not initialized".into()),
    }
}

pub fn sign_all(payer: &Keypair, batch: Vec<Vec<Instruction>>, nonces: &[(Pubkey, Hash)]) -> Vec<Transaction> {
    batch
        .into_iter()
        .zip(nonces)
        .map(|(mut instructions, (account, nonce))| {
            instructions.insert(0, system_instruction::advance_nonce_account(account, &payer.pubkey())); //~ CRITICAL AdvanceNonceAccount as instruction 0
            Transaction::new_signed_with_payer(&instructions, Some(&payer.pubkey()), &[payer], *nonce) //~ CRITICAL durable nonce value is used as the blockhash
        })
        .collect()
}

pub fn rent(client: &RpcClient) -> Result<u64> {
    Ok(client.get_minimum_balance_for_rent_exemption(State::size())?) //~ INFO `nonce::State`
}
