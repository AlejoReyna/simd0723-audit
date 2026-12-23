import { Connection, Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js';
import { build } from '~/shared/build';

export async function presign(connection: Connection, payer: Keypair, account: PublicKey, instructions: TransactionInstruction[]) {
  const stored = await connection.getNonce(account); //~ HIGH `getNonce`
  return build(payer, instructions, stored!.nonce); //~ CRITICAL durable nonce value is used as the blockhash
}

export async function sendNow(connection: Connection, payer: Keypair, instructions: TransactionInstruction[]) {
  const { blockhash } = await connection.getLatestBlockhash();
  return connection.sendTransaction(build(payer, instructions, blockhash));
}
