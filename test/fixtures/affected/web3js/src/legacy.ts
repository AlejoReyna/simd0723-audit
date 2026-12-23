import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';

export async function transferWithNonce(connection: Connection, payer: Keypair, noncePubkey: PublicKey, to: PublicKey) {
  const stored = await connection.getNonce(noncePubkey, 'finalized'); //~ HIGH `getNonce` fetches a nonce value

  const tx = new Transaction();
  tx.add(SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: payer.publicKey })); //~ CRITICAL AdvanceNonceAccount as instruction 0
  tx.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: 1_000 }));
  tx.recentBlockhash = stored!.nonce; //~ CRITICAL durable nonce value is used as the blockhash
  tx.feePayer = payer.publicKey;
  tx.sign(payer);

  return connection.sendRawTransaction(tx.serialize());
}

/** The blockhash is a nonce on one path only: the finding belongs where the nonce comes in. */
export async function transferEitherWay(connection: Connection, payer: Keypair, to: PublicKey, noncePubkey?: PublicKey) {
  let { blockhash } = await connection.getLatestBlockhash();
  const tx = new Transaction();

  if (noncePubkey) {
    const account = await connection.getNonce(noncePubkey); //~ HIGH `getNonce`
    blockhash = account!.nonce; //~ CRITICAL durable nonce value is used as the blockhash
    tx.add(SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: payer.publicKey })); //~ CRITICAL AdvanceNonceAccount as instruction 0
  }
  tx.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: 1_000 }));
  tx.recentBlockhash = blockhash;
  return tx;
}
