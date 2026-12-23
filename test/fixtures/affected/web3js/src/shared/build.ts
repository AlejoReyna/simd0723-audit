import { Keypair, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';

/** Says nothing about where the blockhash comes from: that is up to the callers. */
export function build(payer: Keypair, instructions: TransactionInstruction[], blockhash: string): VersionedTransaction {
  const message = new TransactionMessage({ payerKey: payer.publicKey, instructions, recentBlockhash: blockhash });
  const tx = new VersionedTransaction(message.compileToV0Message());
  tx.sign([payer]);
  return tx;
}
