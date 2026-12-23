import { fetchAllNonce } from '@solana-program/system';
import {
  type Address,
  type Blockhash,
  type Rpc,
  type SolanaRpcApi,
  type TransactionMessage,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';

const NEVER = 2n ** 64n - 1n;

/** A nonce in the slot of an ordinary blockhash: the transaction is still a durable nonce transaction. */
export async function stampAll(rpc: Rpc<SolanaRpcApi>, addresses: Address[], messages: TransactionMessage[]) {
  const accounts = await fetchAllNonce(rpc, addresses); //~ HIGH `fetchAllNonce` fetches a nonce value
  return messages.map((message, index) => {
    const blockhash = accounts[index]!.data.blockhash as string as Blockhash;
    return setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: NEVER }, message); //~ CRITICAL durable nonce value is used as the blockhash
  });
}

export async function stampFirst(rpc: Rpc<SolanaRpcApi>, addresses: Address[], message: TransactionMessage) {
  const [first] = (await fetchAllNonce(rpc, addresses)).map(({ data }) => data.blockhash as string as Blockhash); //~ HIGH `fetchAllNonce` fetches a nonce value
  return setTransactionMessageLifetimeUsingBlockhash({ blockhash: first!, lastValidBlockHeight: NEVER }, message); //~ CRITICAL durable nonce value is used as the blockhash
}

export async function readyHashes(rpc: Rpc<SolanaRpcApi>, addresses: Address[]): Promise<string[]> {
  return (await fetchAllNonce(rpc, addresses)).map((account) => account.data.blockhash); //~ HIGH `fetchAllNonce` fetches a nonce value
}

export async function authorities(rpc: Rpc<SolanaRpcApi>, addresses: Address[]): Promise<Address[]> {
  return (await fetchAllNonce(rpc, addresses)).map((account) => account.data.authority); //~ INFO `fetchAllNonce`
}

export async function show(rpc: Rpc<SolanaRpcApi>, addresses: Address[]): Promise<void> {
  const accounts = await fetchAllNonce(rpc, addresses); //~ INFO `fetchAllNonce`
  for (const { address, data } of accounts) console.log(address, data.blockhash);
}
