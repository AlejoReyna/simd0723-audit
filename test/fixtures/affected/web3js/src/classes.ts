import { PublicKey, Transaction, TransactionInstruction, TransactionMessage } from '@solana/web3.js';
import type { Blockhash, Connection, NonceAccount } from '@solana/web3.js';

/** Its field is called a hash; the constructor shows whose. */
export class SignedLater {
  private readonly hash: string;

  constructor(nonceValue: string) {
    this.hash = nonceValue;
  }

  message(payerKey: PublicKey, instructions: TransactionInstruction[]) {
    return new TransactionMessage({ payerKey, instructions, recentBlockhash: this.hash }); //~ CRITICAL durable nonce value is used as the blockhash
  }
}

/** Takes any lifetime, so it is the callers that matter. */
export class Builder {
  constructor(
    private readonly payerKey: PublicKey,
    private readonly lifetime: string,
  ) {}

  message(instructions: TransactionInstruction[]) {
    return new TransactionMessage({ payerKey: this.payerKey, instructions, recentBlockhash: this.lifetime });
  }

  legacy(instructions: TransactionInstruction[], blockhash: Blockhash) {
    const transaction = new Transaction().add(...instructions);
    transaction.recentBlockhash = blockhash;
    return transaction;
  }
}

export async function build(connection: Connection, payerKey: PublicKey, stored: NonceAccount, instructions: TransactionInstruction[]) {
  const { blockhash } = await connection.getLatestBlockhash();
  const recent = new Builder(payerKey, blockhash);
  const durable = new Builder(payerKey, stored.nonce); //~ CRITICAL durable nonce value is used as the blockhash
  return [
    recent.message(instructions),
    recent.legacy(instructions, blockhash),
    durable.message(instructions),
    durable.legacy(instructions, stored.nonce), //~ CRITICAL durable nonce value is used as the blockhash
  ];
}
