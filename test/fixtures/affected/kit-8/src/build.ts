import type { SystemPlugin } from '@solana-program/system';
import {
  type Address,
  type Nonce,
  type Transaction,
  type TransactionMessage,
  type TransactionMessageWithFeePayer,
  type TransactionSigner,
  assertIsTransactionWithDurableNonceLifetime,
  isTransactionMessageWithDurableNonceLifetime,
  isTransactionWithDurableNonceLifetime,
  setTransactionMessageLifetimeUsingDurableNonce,
} from '@solana/kit';

type Client = { system: SystemPlugin };

const toNonce = (value: Address): Nonce => value as string as Nonce;

export async function withNonce(
  client: Client,
  message: TransactionMessage & TransactionMessageWithFeePayer,
  nonceAccountAddress: Address,
  authority: TransactionSigner,
) {
  const account = await client.system.accounts.nonce.fetch(nonceAccountAddress); //~ HIGH `nonce.fetch` fetches a nonce value
  return setTransactionMessageLifetimeUsingDurableNonce( //~ CRITICAL `setTransactionMessageLifetimeUsingDurableNonce`
    { nonce: toNonce(account.data.blockhash), nonceAccountAddress, nonceAuthorityAddress: authority.address },
    message,
  );
}

export function route(message: TransactionMessage, transaction: Transaction): string {
  if (isTransactionMessageWithDurableNonceLifetime(message)) return 'offline'; //~ HIGH `isTransactionMessageWithDurableNonceLifetime`
  if (isTransactionWithDurableNonceLifetime(transaction)) return 'stored'; //~ HIGH `isTransactionWithDurableNonceLifetime`
  return 'online';
}

export function requireNonce(transaction: Transaction): string {
  assertIsTransactionWithDurableNonceLifetime(transaction); //~ CRITICAL `assertIsTransactionWithDurableNonceLifetime`
  return transaction.lifetimeConstraint.nonce;
}
