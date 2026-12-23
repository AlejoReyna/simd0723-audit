import {
  type FullySignedTransaction,
  type TransactionWithDurableNonceLifetime,
  SOLANA_ERROR__INVALID_NONCE,
  SOLANA_ERROR__NONCE_ACCOUNT_NOT_FOUND,
  isSolanaError,
  sendAndConfirmDurableNonceTransactionFactory,
} from '@solana/kit';

type Clients = Parameters<typeof sendAndConfirmDurableNonceTransactionFactory>[0];

export async function sendWithNonce(clients: Clients, transaction: FullySignedTransaction & TransactionWithDurableNonceLifetime) {
  const sendAndConfirm = sendAndConfirmDurableNonceTransactionFactory(clients as never); //~ HIGH `sendAndConfirmDurableNonceTransactionFactory` tracks a durable nonce transaction
  try {
    await sendAndConfirm(transaction, { commitment: 'confirmed' });
  } catch (error) {
    if (isSolanaError(error, SOLANA_ERROR__INVALID_NONCE)) return 'nonce already used'; //~ HIGH `SOLANA_ERROR__INVALID_NONCE` handles a durable nonce lifetime failure
    if (isSolanaError(error, SOLANA_ERROR__NONCE_ACCOUNT_NOT_FOUND)) return 'nonce account closed'; //~ HIGH `SOLANA_ERROR__NONCE_ACCOUNT_NOT_FOUND`
    throw error;
  }
  return 'confirmed';
}
