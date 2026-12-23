import { Connection, PublicKey, TransactionInstruction, TransactionMessage } from '@solana/web3.js';
import { loadLifetime } from './lib/lifetime';

function compile(payerKey: PublicKey, hash: string, instructions: TransactionInstruction[]) {
  return new TransactionMessage({ payerKey, recentBlockhash: hash, instructions }).compileToV0Message();
}

export async function compileBatch(connection: Connection, payer: PublicKey, account: PublicKey, batch: TransactionInstruction[][]) {
  const lifetime = await loadLifetime(connection, account);
  return batch.map((instructions) => compile(payer, lifetime.hash, instructions)); //~ CRITICAL durable nonce value is used as the blockhash
}

export async function compileOnline(connection: Connection, payer: PublicKey, instructions: TransactionInstruction[]) {
  const latest = await connection.getLatestBlockhash();
  return compile(payer, latest.blockhash, instructions);
}
