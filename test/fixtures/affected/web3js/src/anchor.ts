import * as anchor from '@coral-xyz/anchor';
import type { Idl, Program } from '@coral-xyz/anchor';

const { SystemProgram, TransactionMessage } = anchor.web3;

export async function buildCall(program: Program<Idl>, method: string, nonceAccount: anchor.web3.PublicKey) {
  const provider = program.provider as anchor.AnchorProvider;
  const account = await provider.connection.getNonce(nonceAccount); //~ HIGH `getNonce`
  const call = await program.methods[method]!().instruction();

  return new TransactionMessage({
    payerKey: provider.publicKey,
    recentBlockhash: account!.nonce, //~ CRITICAL durable nonce value is used as the blockhash
    instructions: [SystemProgram.nonceAdvance({ noncePubkey: nonceAccount, authorizedPubkey: provider.publicKey }), call], //~ CRITICAL AdvanceNonceAccount as instruction 0
  }).compileToV0Message();
}
