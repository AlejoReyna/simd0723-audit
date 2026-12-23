import { gcm } from '@noble/ciphers/aes.js';
import { Keypair, PublicKey } from '@solana/web3.js';
import { createCipheriv, randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';

/** Every message to another wallet gets a fresh nonce. */
export function seal(message: Uint8Array, to: PublicKey, from: Keypair) {
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const box = nacl.box(message, nonce, to.toBytes(), from.secretKey.slice(0, 32));
  return { nonce, box };
}

export function encryptSeed(key: Uint8Array, seed: Uint8Array) {
  const nonce = randomBytes(12);
  const sealed = gcm(key, nonce).encrypt(seed);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  return { nonce: nonce.toString('hex'), sealed, copy: Buffer.concat([cipher.update(seed), cipher.final()]) };
}

export interface EncryptedMessage {
  nonce: string;
  message: string;
  signature: string;
}

export function increment(nonceBytes: Uint8Array): Uint8Array {
  const next = Uint8Array.from(nonceBytes);
  for (let i = 0; i < next.length; i++) if (++next[i]! & 0xff) break;
  return next;
}
