import {
  type Key,
  type NonceAccount,
  type SignBytes,
  cancel,
  execute,
  fetchNonceAccount,
  fetchVectorAccount,
  validUntil,
  vector,
} from '@blueshift-gg/vector';
import { type Connection, type PublicKey, type TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';

/** Vector's own nonce accounts share a name with web3.js's `NonceAccount`, and nothing else. */
export const isAt = (account: NonceAccount, nonce: Uint8Array): boolean => Buffer.from(account.nonce).equals(nonce);

export interface StoredApproval {
  nonceAccount: string;
  nonce: string;
  signature: string;
  validUntil: string;
}

export async function currentNonce(connection: Connection, nonceAccount: PublicKey): Promise<Uint8Array> {
  const { nonce } = await fetchNonceAccount(connection, nonceAccount);
  return nonce;
}

/** Signed offline, expires by slot, and lands in an ordinary transaction with a recent blockhash. */
export async function transfer(connection: Connection, key: Key, sign: SignBytes, feePayer: PublicKey, instructions: TransactionInstruction[]) {
  const account = vector(key);
  const { nonce } = await fetchVectorAccount(connection, account.address);
  const signed = await execute({
    signers: [{ ...account.at(nonce), sign }],
    feePayer,
    instructions,
    validUntil: await validUntil(connection),
  });
  const { blockhash } = await connection.getLatestBlockhash();
  return new VersionedTransaction(
    new TransactionMessage({ payerKey: feePayer, recentBlockhash: blockhash, instructions: signed.instructions }).compileToV0Message(),
  );
}

/** Revokes everything signed at the current nonce. */
export async function revoke(connection: Connection, key: Key, sign: SignBytes, feePayer: PublicKey) {
  const account = vector(key);
  const { nonce } = await fetchVectorAccount(connection, account.address);
  return cancel({ signers: [{ ...account.at(nonce), sign }], feePayer, validUntil: await validUntil(connection) });
}
