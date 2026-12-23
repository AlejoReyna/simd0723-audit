import { Connection, NonceAccount, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import type { AdvanceNonceParams } from '@solana/web3.js';
import { compilePacket, enqueue } from 'packet-tools';

/** The builder is someone else's, but a leading advance next to the stored value leaves no doubt. */
export async function packet(connection: Connection, authorizedPubkey: PublicKey, noncePubkey: PublicKey, ix: TransactionInstruction) {
  const stored = await connection.getNonce(noncePubkey); //~ HIGH `getNonce`
  const instructions = [SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey }), ix]; //~ CRITICAL AdvanceNonceAccount as instruction 0
  return compilePacket(authorizedPubkey, instructions, stored!.nonce);
}

export function packetFor(accounts: AdvanceNonceParams, ix: TransactionInstruction, nonceValue: string) {
  return compilePacket(accounts.authorizedPubkey, [SystemProgram.nonceAdvance(accounts), ix], nonceValue); //~ CRITICAL AdvanceNonceAccount as instruction 0
}

/** Where it goes next is out of sight, but a value called a blockhash is going to be one. */
export async function lifetimeFor(connection: Connection, account: PublicKey) {
  let { blockhash } = await connection.getLatestBlockhash();
  const info = await connection.getAccountInfo(account);
  if (info) blockhash = NonceAccount.fromAccountData(info.data).nonce; //~ CRITICAL durable nonce value is used as the blockhash //~ INFO `NonceAccount.fromAccountData`
  return enqueue(blockhash);
}

export function lifetimeFrom(data: Buffer, lastValidBlockHeight: number) {
  const account = NonceAccount.fromAccountData(data); //~ INFO `NonceAccount.fromAccountData`
  return { blockhash: account.nonce, lastValidBlockHeight }; //~ CRITICAL durable nonce value is used as the blockhash
}

/** What `nonceInfo` expects, handed to a service that sets it. */
export async function issue(service: { issue(options: object): Promise<Transaction> }, connection: Connection, accounts: AdvanceNonceParams) {
  const stored = await connection.getNonce(accounts.noncePubkey); //~ HIGH `getNonce`
  return service.issue({
    lifetime: { nonce: stored!.nonce, nonceInstruction: SystemProgram.nonceAdvance(accounts) }, //~ CRITICAL `nonceInstruction` gives the transaction a durable nonce lifetime
  });
}

// In all of these the advance ends up first, one way or another.

export function draft(accounts: AdvanceNonceParams, transfer: TransactionInstruction) {
  const instructions = [SystemProgram.nonceAdvance(accounts), transfer]; //~ HIGH its blockhash is not visible here
  const result = { kind: 'v0', instructions };
  return result;
}

export function addInOrder(tx: Transaction, accounts: AdvanceNonceParams, transfer: TransactionInstruction) {
  for (const ix of [SystemProgram.nonceAdvance(accounts), transfer]) tx.add(ix); //~ HIGH its blockhash is not visible here
}

export function addEach(tx: Transaction, accounts: AdvanceNonceParams, transfers: TransactionInstruction[]) {
  const instructions = [SystemProgram.nonceAdvance(accounts)].concat(transfers); //~ HIGH its blockhash is not visible here
  instructions.forEach((ix) => tx.add(ix));
}

export function setupOrAdvance(tx: Transaction, setup: TransactionInstruction | undefined, accounts: AdvanceNonceParams) {
  if (setup) {
    tx.add(setup);
  } else {
    tx.add(SystemProgram.nonceAdvance(accounts)); //~ HIGH its blockhash is not visible here
  }
}

/** Here it does not. */
export function afterBudget(tx: Transaction, budget: TransactionInstruction, accounts: AdvanceNonceParams) {
  const instructions = [budget, SystemProgram.nonceAdvance(accounts)]; //~ INFO outside instruction 0
  for (const ix of instructions) tx.add(ix);
}

/** The first transaction only rotates the nonce; the second one depends on it. */
export async function rotateThenBuild(send: (list: TransactionInstruction[]) => Promise<void>, accounts: AdvanceNonceParams, nonceHash: string) {
  await send([SystemProgram.nonceAdvance(accounts)]); //~ HIGH its blockhash is not visible here
  const tx = new Transaction();
  tx.add(SystemProgram.nonceAdvance(accounts)); //~ CRITICAL AdvanceNonceAccount as instruction 0
  tx.recentBlockhash = nonceHash; //~ CRITICAL durable nonce value is used as the blockhash
  return tx;
}
