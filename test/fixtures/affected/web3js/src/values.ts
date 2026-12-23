import {
  Connection,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
} from '@solana/web3.js';
import type { AdvanceNonceParams, NonceInformation } from '@solana/web3.js';

/** Copied from an explorer before going offline, so it stopped being recent long ago. */
const SAVED_HASH = 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k';

export function fromConstant(accounts: AdvanceNonceParams, transfer: TransactionInstruction) {
  const tx = new Transaction();
  tx.recentBlockhash = SAVED_HASH;
  return tx.add(SystemProgram.nonceAdvance(accounts), transfer); //~ HIGH its blockhash is not visible
}

export async function fromEither(connection: Connection, payerKey: PublicKey, a: PublicKey, b: PublicKey, instructions: TransactionInstruction[]) {
  const [first, second] = await Promise.all([connection.getNonce(a), connection.getNonceAndContext(b)]); //~ HIGH `getNonce`
  const stored = first ?? second.value;
  return new TransactionMessage({ payerKey, instructions, recentBlockhash: stored!['nonce'] }); //~ CRITICAL durable nonce value is used as the blockhash
}

/** Fetched in one method and used in another. */
export class Session {
  private lifetime?: string;
  private readonly leading: TransactionInstruction[] = [];

  async start(connection: Connection, accounts: AdvanceNonceParams) {
    const stored = await connection.getNonce(accounts.noncePubkey); //~ HIGH `getNonce`
    this.lifetime = stored!.nonce;
    this.leading.push(SystemProgram.nonceAdvance(accounts)); //~ CRITICAL AdvanceNonceAccount as instruction 0
  }

  message(payerKey: PublicKey, instructions: TransactionInstruction[]) {
    const all = [...this.leading, ...instructions];
    return new TransactionMessage({ payerKey, recentBlockhash: this.lifetime!, instructions: all }); //~ CRITICAL durable nonce value is used as the blockhash
  }
}

/** Set aside for whoever builds the transaction. */
export const queue: { leading?: TransactionInstruction } = {};

export function setAside(accounts: AdvanceNonceParams) {
  queue.leading = SystemProgram.nonceAdvance(accounts); //~ HIGH its blockhash is not visible here
}

export function attach(tx: Transaction, info: NonceInformation) {
  tx.nonceInfo = info; //~ CRITICAL `nonceInfo` gives this transaction a durable nonce lifetime
}

export function isDurable(tx: Transaction): boolean {
  return tx.nonceInfo !== undefined; //~ HIGH `nonceInfo` identifies durable nonce transactions
}

export function send(connection: Connection, raw: Buffer, isNonceTx: boolean) {
  return connection.sendRawTransaction(raw, { skipPreflight: isNonceTx }); //~ HIGH branches on whether the transaction uses a durable nonce
}

export function explain(error: Error): string {
  if (error.name === 'TransactionExpiredNonceInvalidError') return 'the nonce moved on'; //~ HIGH `TransactionExpiredNonceInvalidError`
  return error.message;
}

export function nonceAccountOf(instruction: TransactionInstruction): PublicKey {
  return SystemInstruction.decodeNonceAdvance(instruction).noncePubkey; //~ INFO `SystemInstruction.decodeNonceAdvance`
}

const required = <T>(value: T | null): T => {
  if (value === null) throw new Error('not found');
  return value;
};

export async function throughHelper(connection: Connection, payerKey: PublicKey, account: PublicKey, instructions: TransactionInstruction[]) {
  const { nonce: lifetime } = required(await connection.getNonce(account)); //~ HIGH `getNonce`
  return new TransactionMessage({ payerKey, instructions, recentBlockhash: lifetime }); //~ CRITICAL durable nonce value is used as the blockhash
}

/** A wrapper that takes the same option as `Transaction`. */
export function throughWrapper(create: (options: { nonceInfo: NonceInformation }) => Transaction, nonce: string, accounts: AdvanceNonceParams) {
  return create({ nonceInfo: { nonce, nonceInstruction: SystemProgram.nonceAdvance(accounts) } }); //~ CRITICAL `nonceInfo` gives this transaction a durable nonce lifetime
}
