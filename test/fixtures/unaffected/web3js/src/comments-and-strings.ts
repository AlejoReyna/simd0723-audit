import { Connection } from '@solana/web3.js';

/**
 * We used to call `SystemProgram.nonceAdvance(...)` here and pass `nonceAccount.nonce` as the blockhash:
 *
 *   const tx = new Transaction({ nonceInfo: { nonce, nonceInstruction } });
 *   setTransactionMessageLifetimeUsingDurableNonce({ nonce, nonceAccountAddress }, message);
 */
export const NOTES = [
  'Do not use SystemProgram.createNonceAccount for new integrations.',
  "connection.getNonce(address) returned the durable nonce; tx.recentBlockhash = nonceAccount.nonce",
  `sendAndConfirmDurableNonceTransactionFactory and isDurableNonceTransaction are gone`,
];

/* TODO: delete the nonce account once SystemProgram.nonceWithdraw has run. */
export async function health(connection: Connection): Promise<string> {
  const version = await connection.getVersion();
  return `no durable nonce in use, node ${version['solana-core']}`;
}
