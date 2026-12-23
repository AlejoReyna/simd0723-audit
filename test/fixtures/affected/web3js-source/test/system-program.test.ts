import { SystemInstruction, SystemProgram, Transaction } from '../src';

const accounts = { noncePubkey: 'nonce', authorizedPubkey: 'authority' };

export function presigned(nonce: string) {
  const transaction = new Transaction().add(SystemProgram.nonceAdvance(accounts)); //~ CRITICAL AdvanceNonceAccount as instruction 0
  transaction.recentBlockhash = nonce; //~ CRITICAL durable nonce value is used as the blockhash
  return transaction;
}

export function close(lamports: number) {
  return SystemProgram.nonceWithdraw({ ...accounts, toPubkey: 'wallet', lamports }); //~ INFO `SystemProgram.nonceWithdraw`
}

export function roundTrip() {
  return SystemInstruction.decodeNonceAdvance(SystemProgram.nonceAdvance(accounts)); //~ INFO `SystemInstruction.decodeNonceAdvance`
}
