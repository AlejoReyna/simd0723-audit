import {
  fetchMaybeNonce,
  getAdvanceNonceAccountInstruction,
  getAuthorizeNonceAccountInstruction,
  getCreateAccountInstruction,
  getInitializeNonceAccountInstruction,
  getNonceSize,
  getWithdrawNonceAccountInstruction,
  SYSTEM_PROGRAM_ADDRESS,
} from '@solana-program/system';
import {
  type Address,
  type GetAccountInfoApi,
  type GetLatestBlockhashApi,
  type Instruction,
  type Rpc,
  type TransactionSigner,
  appendTransactionMessageInstruction,
  createTransactionMessage,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';

async function online(rpc: Rpc<GetLatestBlockhashApi>, payer: TransactionSigner, instruction: Instruction) {
  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstruction(instruction, m),
  );
}

export function create(payer: TransactionSigner, nonceAccount: TransactionSigner, rent: bigint): Instruction[] {
  return [
    getCreateAccountInstruction({
      payer,
      newAccount: nonceAccount,
      lamports: lamports(rent),
      space: getNonceSize(),
      programAddress: SYSTEM_PROGRAM_ADDRESS,
    }),
    getInitializeNonceAccountInstruction({ nonceAccount: nonceAccount.address, nonceAuthority: payer.address }), //~ INFO `getInitializeNonceAccountInstruction`
  ];
}

export function handOver(nonceAccount: Address, nonceAuthority: TransactionSigner, newNonceAuthority: Address) {
  return getAuthorizeNonceAccountInstruction({ nonceAccount, nonceAuthority, newNonceAuthority }); //~ INFO `getAuthorizeNonceAccountInstruction`
}

export function close(nonceAccount: Address, nonceAuthority: TransactionSigner, balance: bigint) {
  return getWithdrawNonceAccountInstruction({ //~ INFO `getWithdrawNonceAccountInstruction`
    nonceAccount,
    recipientAccount: nonceAuthority.address,
    nonceAuthority,
    withdrawAmount: balance,
  });
}

/** Leads its transaction, but the lifetime is a recent blockhash. */
export function advance(rpc: Rpc<GetLatestBlockhashApi>, nonceAccount: Address, nonceAuthority: TransactionSigner) {
  return online(rpc, nonceAuthority, getAdvanceNonceAccountInstruction({ nonceAccount, nonceAuthority })); //~ INFO keeps working in a transaction with a recent blockhash
}

export async function exists(rpc: Rpc<GetAccountInfoApi>, address: Address): Promise<boolean> {
  const account = await fetchMaybeNonce(rpc, address); //~ INFO `fetchMaybeNonce`
  return account.exists;
}
