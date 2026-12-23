import {
  type BaseTransactionMessage,
  type TransactionMessageWithDurableNonceLifetime,
  assertIsDurableNonceTransactionMessage,
  isDurableNonceTransaction,
} from '@solana/kit';

export function lifetimeKind(message: BaseTransactionMessage): 'nonce' | 'blockhash' {
  return isDurableNonceTransaction(message) ? 'nonce' : 'blockhash'; //~ HIGH `isDurableNonceTransaction` identifies durable nonce transactions
}

export function nonceOf(message: BaseTransactionMessage): string {
  assertIsDurableNonceTransactionMessage(message); //~ CRITICAL `assertIsDurableNonceTransactionMessage`
  return message.lifetimeConstraint.nonce;
}

export function describe(message: BaseTransactionMessage & TransactionMessageWithDurableNonceLifetime): string { //~ HIGH `TransactionMessageWithDurableNonceLifetime` types this code
  return `valid while the nonce is ${message.lifetimeConstraint.nonce}`;
}
