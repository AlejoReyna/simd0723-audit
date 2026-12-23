import { Connection } from '@solana/web3.js';
import { type JsonRpcProvider, Transaction, type TransactionRequest, Wallet, parseEther } from 'ethers';

/** The other side of the bridge. Account nonces on EVM chains are sequence numbers. */
export async function payOnEthereum(wallet: Wallet, to: string) {
  const nonce = await wallet.getNonce();
  const request: TransactionRequest = { to, nonce, value: parseEther('0.1') };
  return wallet.sendTransaction(request);
}

export async function replace(wallet: Wallet, provider: JsonRpcProvider, useNonce: number | undefined) {
  const nonceInfo = { pending: await provider.getTransactionCount(wallet.address, 'pending'), used: useNonce };
  const transaction = new Transaction();
  transaction.nonce = nonceInfo.used ?? nonceInfo.pending;
  return wallet.signTransaction(transaction);
}

export async function solanaSlot(connection: Connection): Promise<number> {
  return connection.getSlot();
}
