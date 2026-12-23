import { Transaction, TransactionInstruction } from './transaction';

/** As in web3.js, whose source is audited here along with code that uses it. */
export class SystemProgram {
  static programId = '11111111111111111111111111111111';

  static nonceAdvance(params: { noncePubkey: string; authorizedPubkey: string }) {
    return new TransactionInstruction(SystemProgram.programId, [params.noncePubkey, params.authorizedPubkey], [4, 0, 0, 0]);
  }

  static nonceWithdraw(params: { noncePubkey: string; authorizedPubkey: string; toPubkey: string; lamports: number }) {
    return new Transaction().add(new TransactionInstruction(SystemProgram.programId, [params.noncePubkey, params.toPubkey], [5, 0, 0, 0]));
  }
}

export class SystemInstruction {
  static decodeNonceAdvance(instruction: TransactionInstruction) {
    return { noncePubkey: instruction.keys[0], authorizedPubkey: instruction.keys[1] };
  }
}
