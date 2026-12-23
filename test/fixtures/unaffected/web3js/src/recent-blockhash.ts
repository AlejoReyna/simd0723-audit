import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';

// Ordinary transactions. Nothing here uses a durable nonce, and none of it changes under SIMD-0723.

export async function transfer(connection: Connection, payer: Keypair, to: PublicKey) {
  const transaction = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: 1 }));
  return sendAndConfirmTransaction(connection, transaction, [payer]);
}

export async function legacy(connection: Connection, payer: Keypair, instruction: TransactionInstruction) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(instruction);
  transaction.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  transaction.sign(payer);

  const offline = transaction.serialize({ requireAllSignatures: false });
  const signature = await connection.sendRawTransaction(offline, { skipPreflight: false, maxRetries: 3 });
  await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
  return signature;
}

export async function versioned(connection: Connection, payer: Keypair, instructions: TransactionInstruction[]) {
  const latestBlockhash = await connection.getLatestBlockhash();
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: latestBlockhash.blockhash,
    instructions,
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  transaction.sign([payer]);
  const { value } = await connection.simulateTransaction(transaction, { replaceRecentBlockhash: true });
  return value.err ? undefined : connection.sendTransaction(transaction);
}

/** The caller's blockhash, next to a memo nonce that has nothing to do with it. */
export function withMemo(payerKey: PublicKey, { blockhash, nonce }: { blockhash: string; nonce: string }, memoProgram: PublicKey) {
  const memo = new TransactionInstruction({ programId: memoProgram, keys: [], data: Buffer.from(nonce) });
  return new TransactionMessage({ payerKey, recentBlockhash: blockhash, instructions: [memo] }).compileToV0Message();
}

export function placeholder(transaction: Transaction, nonce: number) {
  transaction.recentBlockhash = '11111111111111111111111111111111';
  return { transaction, nonce };
}
