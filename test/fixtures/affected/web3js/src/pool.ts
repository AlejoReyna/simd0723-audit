import {
  type Connection,
  NonceAccount,
  type PublicKey,
  type Signer,
  SystemProgram,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

interface Slot {
  address: PublicKey;
  authority: PublicKey;
  hash: string;
}

interface Draft {
  payer: Signer;
  instructions: TransactionInstruction[];
  hash: string;
}

/** Hands out nonce accounts in turn, so that many transactions can wait at the same time. */
export class NoncePool {
  private readonly connection: Connection;
  private readonly free: Slot[] = [];

  constructor(connection: Connection) {
    this.connection = connection;
  }

  async refill(addresses: PublicKey[]): Promise<void> {
    const accounts = await this.connection.getMultipleAccountsInfo(addresses);
    accounts.forEach((info, index) => {
      if (!info) return;
      const { authorizedPubkey, nonce } = NonceAccount.fromAccountData(info.data); //~ INFO `NonceAccount.fromAccountData`
      this.free.push({ address: addresses[index]!, authority: authorizedPubkey, hash: nonce });
    });
  }

  next(payer: Signer, instructions: TransactionInstruction[]): VersionedTransaction {
    const slot = this.free.shift()!;
    const advance = SystemProgram.nonceAdvance({ noncePubkey: slot.address, authorizedPubkey: slot.authority }); //~ CRITICAL AdvanceNonceAccount as instruction 0
    const draft = { payer, instructions: [advance, ...instructions], hash: slot.hash };
    return sign(draft); //~ CRITICAL durable nonce value is used as the blockhash
  }

  async ordinary(payer: Signer, instructions: TransactionInstruction[]): Promise<VersionedTransaction> {
    const { blockhash } = await this.connection.getLatestBlockhash();
    const draft = { payer, instructions, hash: blockhash };
    return sign(draft);
  }
}

function sign({ payer, instructions, hash }: Draft): VersionedTransaction {
  const message = new TransactionMessage({ payerKey: payer.publicKey, instructions, recentBlockhash: hash });
  const transaction = new VersionedTransaction(message.compileToV0Message());
  transaction.sign([payer]);
  return transaction;
}
