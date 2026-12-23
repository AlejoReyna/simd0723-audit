import { Connection, PublicKey } from '@solana/web3.js';

export interface Lifetime {
  hash: string;
}

/** Nothing in the name or the return type says that this is a nonce: the value has to be followed. */
export async function loadLifetime(connection: Connection, account: PublicKey): Promise<Lifetime> {
  const response = await connection.getNonce(account); //~ HIGH `getNonce`
  return { hash: response!.nonce };
}
