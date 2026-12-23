import { BN } from 'bn.js';
import { Connection, PublicKey, TransactionInstruction, TransactionMessage } from '@solana/web3.js';
import { fetchNonce, getAdvanceNonceAccountInstruction } from './generated';

/** "Nonce" for a PDA bump seed, as older programs call it. */
export async function vaultSigner(market: PublicKey, programId: PublicKey) {
  const [vault, nonce] = await PublicKey.findProgramAddress([market.toBuffer()], programId);
  const vaultSignerNonce = new BN(nonce);
  return { vault, vaultSignerNonce };
}

export function postMessage(programId: PublicKey, nonce: number, payload: Buffer, consistencyLevel: number) {
  const data = Buffer.concat([Buffer.from([1]), Buffer.from(Uint32Array.of(nonce).buffer), payload, Buffer.from([consistencyLevel])]);
  return new TransactionInstruction({ programId, keys: [], data });
}

export interface Order {
  nonce: bigint;
  authority: string;
  signature: string;
}

/** This program keeps replay-protection nonces in accounts of its own. */
export async function settle(connection: Connection, payerKey: PublicKey, nonceAddress: PublicKey) {
  const account = await fetchNonce(connection, nonceAddress);
  const { blockhash } = await connection.getLatestBlockhash();
  return new TransactionMessage({
    payerKey,
    recentBlockhash: blockhash,
    instructions: [getAdvanceNonceAccountInstruction(nonceAddress, account.nonce)],
  }).compileToV0Message();
}

/** State that is rebuilt from itself, with several ways to go round. */
export function lastNonce(updates: { nonce?: number; order?: Order }[]) {
  let state: { nonce?: number; order?: Order } = {};
  let previous = state;
  for (const update of updates) {
    previous = { ...state, ...previous };
    state = { ...previous, ...state, ...update };
    if (update.order) state = { ...state, order: { ...state.order, ...update.order } };
  }
  return state.nonce === previous.nonce ? undefined : state.nonce;
}
