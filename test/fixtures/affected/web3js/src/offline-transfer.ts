import { Connection, Keypair, NonceAccount, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';

/** Built online, signed on an air-gapped machine, submitted days later. */
export async function buildOfflineTransfer(connection: Connection, payer: Keypair, noncePubkey: PublicKey, to: PublicKey) {
  const account = await connection.getAccountInfo(noncePubkey);
  const nonceAccount = NonceAccount.fromAccountData(account!.data); //~ INFO NonceAccount.fromAccountData

  const transaction = new Transaction({
    feePayer: payer.publicKey,
    minContextSlot: 0,
    nonceInfo: { //~ CRITICAL `nonceInfo` gives this transaction a durable nonce lifetime
      nonce: nonceAccount.nonce,
      nonceInstruction: SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: payer.publicKey }),
    },
  });
  transaction.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: 1_000 }));
  transaction.partialSign(payer);

  return transaction.serialize({ requireAllSignatures: false }).toString('base64'); //~ HIGH serializes a durable nonce transaction
}

export function withSharedOptions(payer: PublicKey, nonceInfo: { nonce: string; nonceInstruction: ReturnType<typeof SystemProgram.nonceAdvance> }) {
  const options = { feePayer: payer, minContextSlot: 0, nonceInfo }; //~ CRITICAL `nonceInfo`
  return new Transaction(options);
}

export function convert(transaction: Transaction, noncePubkey: PublicKey, authorizedPubkey: PublicKey, nonce: string) {
  transaction.nonceInfo = { //~ CRITICAL `nonceInfo`
    nonce,
    nonceInstruction: SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey }),
  };
  return transaction;
}
