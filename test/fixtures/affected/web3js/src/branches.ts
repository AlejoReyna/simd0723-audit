import { Connection, NonceAccount, NonceInformation, Transaction } from '@solana/web3.js';

type Lifetime = 'blockhash' | 'durable_nonce';

/** Whether something already signed can still land. */
export function isPending(data: Buffer, signed: Transaction): boolean {
  const { nonce } = NonceAccount.fromAccountData(data); //~ INFO `NonceAccount.fromAccountData`
  return nonce === signed.recentBlockhash; //~ HIGH compares the stored nonce
}

export function timeout(lifetime: Lifetime): number {
  return lifetime === 'durable_nonce' ? Number.POSITIVE_INFINITY : 60_000; //~ HIGH `durable_nonce` identifies durable nonce transactions
}

export function describe(kind: string): string {
  switch (kind) {
    case 'durable-nonce': //~ HIGH `durable-nonce` identifies durable nonce transactions
      return 'does not expire';
    default:
      return 'expires after 151 blocks';
  }
}

type HashOrNonce = { recentBlockhash: string } | { nonce: NonceInformation }; //~ HIGH `NonceInformation` types this code to durable nonce lifetimes

/** Only one of the two is a durable nonce. */
export async function apply(connection: Connection, tx: Transaction, hashOrNonce?: HashOrNonce) {
  if (hashOrNonce && 'recentBlockhash' in hashOrNonce) tx.recentBlockhash = hashOrNonce.recentBlockhash;
  else if (hashOrNonce) tx.nonceInfo = hashOrNonce.nonce; //~ CRITICAL `nonceInfo`
  else tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
}
