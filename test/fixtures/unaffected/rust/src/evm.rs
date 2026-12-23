use crate::ethereum::{Provider, Transaction, Wallet};

const NONCE_ARG: &str = "nonce";

/// The other side of the bridge. Account nonces on EVM chains are sequence numbers.
pub fn pay(provider: &Provider, wallet: &Wallet, args: &[(&str, u64)], use_nonce: Option<u64>) -> Option<Vec<u8>> {
    let from_args = args.iter().find(|(name, _)| *name == NONCE_ARG).map(|(_, value)| *value);
    let nonce = from_args.or(use_nonce).unwrap_or_else(|| provider.transaction_count(wallet));
    let mut tx = Transaction::new(wallet.address(), 1_000, nonce);
    if use_nonce.is_some() {
        provider.send_transaction(&tx);
    }
    tx.sign(wallet, nonce);
    Some(tx.encode())
}
