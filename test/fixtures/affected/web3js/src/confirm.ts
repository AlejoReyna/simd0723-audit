import {
  Connection,
  DurableNonceTransactionConfirmationStrategy,
  PublicKey,
  TransactionExpiredNonceInvalidError,
  VersionedTransaction,
} from '@solana/web3.js';

export async function confirm(connection: Connection, signature: string, nonceAccountPubkey: PublicKey, nonceValue: string, minContextSlot: number) {
  try {
    await connection.confirmTransaction( //~ HIGH `confirmTransaction` tracks a durable nonce transaction
      { signature, minContextSlot, nonceAccountPubkey, nonceValue },
      'confirmed',
    );
  } catch (error) {
    if (error instanceof TransactionExpiredNonceInvalidError) return false; //~ HIGH `TransactionExpiredNonceInvalidError`
    throw error;
  }
  return true;
}

export async function confirmWith(connection: Connection, strategy: DurableNonceTransactionConfirmationStrategy) { //~ HIGH `DurableNonceTransactionConfirmationStrategy`
  return connection.confirmTransaction(strategy, 'confirmed');
}

export async function send(connection: Connection, transaction: VersionedTransaction, useDurableNonce: boolean) {
  if (useDurableNonce) { //~ HIGH branches on whether the transaction uses a durable nonce
    return connection.sendRawTransaction(transaction.serialize(), { skipPreflight: true, maxRetries: 0 });
  }
  return connection.sendRawTransaction(transaction.serialize());
}
