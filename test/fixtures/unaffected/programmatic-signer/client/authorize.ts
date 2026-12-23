import {
  ED25519_VERIFIER_PROGRAM_ADDRESS,
  type ExecuteInput,
  ed25519AuthoritySignature,
  fetchNonce,
  getConsumeNonceInstruction,
  getExecuteInstruction,
} from '@solana-program/programmatic-signer';
import {
  type Address,
  type Blockhash,
  type GetAccountInfoApi,
  type GetLatestBlockhashApi,
  type Instruction,
  type Rpc,
  type TransactionSigner,
  appendTransactionMessageInstruction,
  appendTransactionMessageInstructions,
  compileTransactionMessage,
  createTransactionMessage,
  getCompiledTransactionMessageEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';

/** Stored until the relayer needs it. The nonce is the program's, not a durable nonce. */
export interface Authorization {
  nonceAccount: Address;
  nonce: Address;
  signature: Uint8Array;
}

/** The message the authority signs offline carries the program's nonce where a blockhash would go. */
export async function executionMessage(rpc: Rpc<GetAccountInfoApi>, signerPda: Address, nonceAccount: Address, instructions: Instruction[]) {
  const { data } = await fetchNonce(rpc, nonceAccount);
  const nonce = data.nonce as string as Blockhash;
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayer(signerPda, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: nonce, lastValidBlockHeight: 0n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(message));
}

/** The relayer pays, with a recent blockhash. The program verifies the signature and executes via CPI. */
export async function relay(
  rpc: Rpc<GetLatestBlockhashApi>,
  relayer: TransactionSigner,
  { nonce, signature }: Authorization,
  approved: Pick<ExecuteInput, 'accountKeys' | 'header' | 'instructions'>,
) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  const execute = getExecuteInstruction({
    ...approved,
    expectedNonce: nonce,
    relaySigners: [],
    signatures: [ed25519AuthoritySignature(1, signature)],
    verifiers: [ED25519_VERIFIER_PROGRAM_ADDRESS],
  });
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(relayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstruction(execute, m),
  );
  return signTransactionMessageWithSigners(message);
}

/** A failed transaction revokes nothing; consuming the nonce does. */
export const revoke = (authority: TransactionSigner, nonceAccount: Address) => getConsumeNonceInstruction({ authority, nonceAccount });
