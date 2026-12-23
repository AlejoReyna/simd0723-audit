import { getTransferSolInstruction } from '@solana-program/system';
import {
  type Address,
  type GetLatestBlockhashApi,
  type Rpc,
  type TransactionSigner,
  appendTransactionMessageInstruction,
  assertIsTransactionMessageWithBlockhashLifetime,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  lamports,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';

/** No nonce anywhere: the lifetime comes from the cluster. */
export async function transfer(rpc: Rpc<GetLatestBlockhashApi>, source: TransactionSigner, destination: Address) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(source, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstruction(getTransferSolInstruction({ source, destination, amount: lamports(1n) }), m),
  );
  assertIsTransactionMessageWithBlockhashLifetime(message);
  return getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(message));
}

export const createSender = (clients: Parameters<typeof sendAndConfirmTransactionFactory>[0]) => sendAndConfirmTransactionFactory(clients as never);
