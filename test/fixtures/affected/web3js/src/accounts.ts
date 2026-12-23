import { Connection, Keypair, NONCE_ACCOUNT_LENGTH, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';

export async function create(connection: Connection, payer: Keypair, nonce: Keypair) {
  const lamports = await connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
  const transaction = SystemProgram.createNonceAccount({ //~ INFO `SystemProgram.createNonceAccount`
    fromPubkey: payer.publicKey,
    noncePubkey: nonce.publicKey,
    authorizedPubkey: payer.publicKey,
    lamports,
  });
  return sendAndConfirmTransaction(connection, transaction, [payer, nonce]);
}

export async function rotateAuthority(connection: Connection, payer: Keypair, noncePubkey: PublicKey, newAuthorizedPubkey: PublicKey) {
  const transaction = new Transaction().add(
    SystemProgram.nonceAuthorize({ noncePubkey, authorizedPubkey: payer.publicKey, newAuthorizedPubkey }), //~ INFO `SystemProgram.nonceAuthorize`
  );
  return sendAndConfirmTransaction(connection, transaction, [payer]);
}

/** Cashing out a nonce account keeps working after activation. */
export async function close(connection: Connection, payer: Keypair, noncePubkey: PublicKey) {
  const lamports = await connection.getBalance(noncePubkey);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight }).add(
    SystemProgram.nonceWithdraw({ noncePubkey, authorizedPubkey: payer.publicKey, toPubkey: payer.publicKey, lamports }), //~ INFO `SystemProgram.nonceWithdraw`
  );
  return sendAndConfirmTransaction(connection, transaction, [payer]);
}

/** An advance with a recent blockhash is an ordinary transaction, even as instruction 0. */
export async function advanceByHand(connection: Connection, payer: Keypair, noncePubkey: PublicKey) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const transaction = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight });
  transaction.add(SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: payer.publicKey })); //~ INFO keeps working in a transaction with a recent blockhash
  return sendAndConfirmTransaction(connection, transaction, [payer]);
}

export async function show(connection: Connection, noncePubkey: PublicKey) {
  const account = await connection.getNonce(noncePubkey); //~ INFO reading them with `getNonce`
  if (!account) return console.log('no such account');
  console.log(`authority ${account.authorizedPubkey.toBase58()}, nonce ${account.nonce}`);
}
