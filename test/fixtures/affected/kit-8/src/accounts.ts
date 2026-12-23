import { type SystemPlugin, parseAdvanceNonceAccountInstruction } from '@solana-program/system';
import type { Address, TransactionSigner } from '@solana/kit';

type Client = { system: SystemPlugin };

/** `sendTransaction` plans the transaction itself, with a recent blockhash. */
export async function maintain(client: Client, nonceAccount: Address, nonceAuthority: TransactionSigner, newNonceAuthority: Address) {
  await client.system.instructions.advanceNonceAccount({ nonceAccount, nonceAuthority }).sendTransaction(); //~ INFO AdvanceNonceAccount is unchanged by SIMD-0723
  await client.system.instructions.authorizeNonceAccount({ nonceAccount, nonceAuthority, newNonceAuthority }).sendTransaction(); //~ INFO `authorizeNonceAccount`
}

export async function close(client: Client, nonceAccount: Address, nonceAuthority: TransactionSigner) {
  const account = await client.system.accounts.nonce.fetch(nonceAccount); //~ INFO `nonce.fetch`
  await client.system.instructions
    .withdrawNonceAccount({ nonceAccount, recipientAccount: nonceAuthority.address, nonceAuthority, withdrawAmount: account.lamports }) //~ INFO `withdrawNonceAccount`
    .sendTransaction();
}

export function noncesUsed(instructions: Parameters<typeof parseAdvanceNonceAccountInstruction>[0][]): Address[] {
  return instructions.map((instruction) => parseAdvanceNonceAccountInstruction(instruction).accounts.nonceAccount.address); //~ INFO `parseAdvanceNonceAccountInstruction`
}
