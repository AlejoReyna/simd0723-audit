const web3 = require('@solana/web3.js');
const { SystemProgram, Transaction } = require('@solana/web3.js');

async function presign(connection, payer, noncePubkey, instruction) {
  const { nonce } = await connection.getNonce(noncePubkey); //~ HIGH `getNonce`

  const transaction = new web3.Transaction();
  transaction.recentBlockhash = nonce; //~ CRITICAL durable nonce value is used as the blockhash
  transaction.add(web3.SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: payer.publicKey }), instruction); //~ CRITICAL AdvanceNonceAccount as instruction 0
  transaction.sign(payer);
  return transaction.serialize();
}

async function withdraw(connection, payer, noncePubkey, lamports) {
  const transaction = new Transaction().add(
    SystemProgram.nonceWithdraw({ noncePubkey, authorizedPubkey: payer.publicKey, toPubkey: payer.publicKey, lamports }), //~ INFO `SystemProgram.nonceWithdraw`
  );
  return web3.sendAndConfirmTransaction(connection, transaction, [payer]);
}

module.exports = { presign, withdraw };
