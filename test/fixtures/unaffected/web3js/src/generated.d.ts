import type { Connection, PublicKey, TransactionInstruction } from '@solana/web3.js';

export function fetchNonce(connection: Connection, address: PublicKey): Promise<{ nonce: bigint }>;
export function getAdvanceNonceAccountInstruction(address: PublicKey, nonce: bigint): TransactionInstruction;
