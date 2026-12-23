use solana_keypair::Keypair;
use solana_nonce::state::State;
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_nonce_utils::{data_from_account, get_account};
use solana_signer::Signer;
use solana_system_interface::instruction as system_instruction;
use solana_transaction::Transaction;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn create(client: &RpcClient, payer: &Keypair, nonce: &Keypair) -> Result<()> {
    let rent = client.get_minimum_balance_for_rent_exemption(State::size())?; //~ INFO `nonce::State`
    let instructions = system_instruction::create_nonce_account(&payer.pubkey(), &nonce.pubkey(), &payer.pubkey(), rent); //~ INFO `create_nonce_account`
    let blockhash = client.get_latest_blockhash()?;
    let tx = Transaction::new_signed_with_payer(&instructions, Some(&payer.pubkey()), &[payer, nonce], blockhash);
    client.send_and_confirm_transaction(&tx)?;
    Ok(())
}

pub fn rotate_authority(client: &RpcClient, payer: &Keypair, nonce_account: &Pubkey, new_authority: &Pubkey) -> Result<()> {
    let instruction = system_instruction::authorize_nonce_account(nonce_account, &payer.pubkey(), new_authority); //~ INFO `authorize_nonce_account`
    send(client, payer, instruction)
}

/// Cashing out a nonce account keeps working after activation.
pub fn close(client: &RpcClient, payer: &Keypair, nonce_account: &Pubkey) -> Result<()> {
    let balance = client.get_balance(nonce_account)?;
    let instruction = system_instruction::withdraw_nonce_account(nonce_account, &payer.pubkey(), &payer.pubkey(), balance); //~ INFO `withdraw_nonce_account`
    send(client, payer, instruction)
}

/// Leads its transaction, but the lifetime is a recent blockhash.
pub fn advance(client: &RpcClient, payer: &Keypair, nonce_account: &Pubkey) -> Result<()> {
    let instruction = system_instruction::advance_nonce_account(nonce_account, &payer.pubkey()); //~ INFO keeps working in a transaction with a recent blockhash
    send(client, payer, instruction)
}

fn send(client: &RpcClient, payer: &Keypair, instruction: solana_instruction::Instruction) -> Result<()> {
    let recent_blockhash = client.get_latest_blockhash()?;
    let tx = Transaction::new_signed_with_payer(&[instruction], Some(&payer.pubkey()), &[payer], recent_blockhash);
    client.send_and_confirm_transaction(&tx)?;
    Ok(())
}

pub fn show(client: &RpcClient, nonce_account: &Pubkey) -> Result<()> {
    let account = get_account(client, nonce_account)?; //~ INFO `nonce_utils::get_account`
    let data = data_from_account(&account)?; //~ INFO `nonce_utils::data_from_account`
    println!("authority {}, nonce {}", data.authority, data.blockhash());
    Ok(())
}
