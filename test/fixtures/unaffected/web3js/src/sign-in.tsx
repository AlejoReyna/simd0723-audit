import { Connection, PublicKey, VersionedTransaction } from '@solana/web3.js';
import jwt from 'jsonwebtoken';
import nacl from 'tweetnacl';

/** Sign in with Solana: the nonce protects the login from replay and never reaches a transaction. */
interface SignInInput {
  domain: string;
  address: string;
  statement: string;
  nonce: string;
  issuedAt: string;
}

interface SignInResult {
  message: string;
  signature: string;
  nonce: string;
}

const usedNonces = new Set<string>();

async function fetchNonce(): Promise<string> {
  const response = await fetch('/api/auth/nonce');
  return ((await response.json()) as { nonce: string }).nonce;
}

export async function createInput(address: string): Promise<SignInInput> {
  const nonce = await fetchNonce();
  return { domain: location.host, address, statement: 'Sign in', nonce, issuedAt: new Date().toISOString() };
}

export function verify(input: SignInInput, result: SignInResult): boolean {
  const isKnownNonce = usedNonces.has(result.nonce);
  if (isKnownNonce || input.nonce !== result.nonce) return false;
  usedNonces.add(result.nonce);
  return nacl.sign.detached.verify(Buffer.from(result.message), Buffer.from(result.signature, 'base64'), new PublicKey(input.address).toBytes());
}

/** The login decides whether to send anything; the transaction itself has a recent blockhash. */
export async function checkout(connection: Connection, transaction: VersionedTransaction, isValidNonce: boolean) {
  if (!isValidNonce) throw new Error('nonce already used');
  const signature = isValidNonce ? await connection.sendTransaction(transaction) : undefined;
  return signature;
}

export function session(address: string, nonce: string, secret: string): string {
  return jwt.sign({ sub: address, nonce }, secret, { expiresIn: '1h' });
}

export const contentSecurityPolicy = (nonce: string): string => `script-src 'nonce-${nonce}'`;
