import { fetchNonce } from '@solana-program/system';
import {
  type Address,
  type GetAccountInfoApi,
  type Instruction,
  type Nonce,
  type Rpc,
  type SendTransactionApi,
  type TransactionSigner,
  appendTransactionMessageInstructions,
  assertIsTransactionMessageWithDurableNonceLifetime,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingDurableNonce,
  signTransactionMessageWithSigners,
} from '@solana/kit';

export async function signForLater(
  rpc: Rpc<GetAccountInfoApi & SendTransactionApi>,
  signer: TransactionSigner,
  nonceAccountAddress: Address,
  instructions: Instruction[],
) {
  const { data } = await fetchNonce(rpc, nonceAccountAddress); //~ HIGH `fetchNonce` fetches a nonce value

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) =>
      setTransactionMessageLifetimeUsingDurableNonce( //~ CRITICAL `setTransactionMessageLifetimeUsingDurableNonce` gives the transaction a durable nonce lifetime
        { nonce: data.blockhash as string as Nonce, nonceAccountAddress, nonceAuthorityAddress: signer.address },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  assertIsTransactionMessageWithDurableNonceLifetime(message); //~ CRITICAL `assertIsTransactionMessageWithDurableNonceLifetime` selects durable nonce transactions
  return getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(message));
}

/** Writes the constraint by hand instead of using the setter. */
export function withLifetime<TMessage extends object>(message: TMessage, nonce: Nonce) {
  return Object.freeze({ ...message, lifetimeConstraint: { nonce } }); //~ CRITICAL `lifetimeConstraint` gives the transaction a durable nonce lifetime
}
