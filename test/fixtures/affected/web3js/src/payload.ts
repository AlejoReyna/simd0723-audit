import { Connection, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

/** What the online machine hands to the offline signer. */
export interface SigningRequest { //~ HIGH `SigningRequest`
  nonceAccount: string;
  nonceAuthority: string;
  messageBase64: string;
}

export type StoredTransfer = { //~ HIGH `StoredTransfer`
  durableNonce: string;
  signatures: string[];
};

/** Handed to a builder elsewhere, so the blockhash it ends up with cannot be seen from here. */
export function leadingInstruction(noncePubkey: PublicKey, authorizedPubkey: PublicKey): TransactionInstruction {
  return SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey }); //~ HIGH its blockhash is not visible here
}

export async function requestFor(connection: Connection, account: PublicKey, authority: PublicKey): Promise<Partial<SigningRequest>> {
  const slot = await connection.getSlot();
  return { nonceAccount: account.toBase58(), nonceAuthority: `${authority.toBase58()}@${slot}` };
}
