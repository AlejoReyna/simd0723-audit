import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

export async function signForLater(
  connection: Connection,
  payer: Keypair,
  nonceAccountPubkey: PublicKey,
  instructions: TransactionInstruction[],
): Promise<Uint8Array> {
  const { value: nonceAccount } = await connection.getNonceAndContext(nonceAccountPubkey); //~ HIGH `getNonceAndContext` fetches a nonce value
  if (!nonceAccount) throw new Error('nonce account not found');

  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: nonceAccount.nonce, //~ CRITICAL durable nonce value is used as the blockhash
    instructions: [
      SystemProgram.nonceAdvance({ //~ CRITICAL AdvanceNonceAccount as instruction 0
        noncePubkey: nonceAccountPubkey,
        authorizedPubkey: payer.publicKey,
      }),
      ...instructions,
    ],
  }).compileToV0Message();

  const transaction = new VersionedTransaction(message);
  transaction.sign([payer]);

  const { value } = await connection.simulateTransaction(transaction); //~ HIGH simulates a durable nonce transaction
  if (value.err) throw new Error(JSON.stringify(value.err));
  return transaction.serialize();
}
