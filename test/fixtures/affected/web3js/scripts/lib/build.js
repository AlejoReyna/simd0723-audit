const { TransactionMessage, VersionedTransaction } = require('@solana/web3.js');

exports.build = (payer, instructions, hash) => {
  const message = new TransactionMessage({ payerKey: payer.publicKey, instructions, recentBlockhash: hash });
  const transaction = new VersionedTransaction(message.compileToV0Message());
  transaction.sign([payer]);
  return transaction;
};
