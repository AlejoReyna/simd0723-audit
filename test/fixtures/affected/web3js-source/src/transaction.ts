export class TransactionInstruction {
  constructor(
    readonly programId: string,
    readonly keys: string[],
    readonly data: number[],
  ) {}
}

export class Transaction {
  recentBlockhash?: string;
  instructions: TransactionInstruction[] = [];

  add(...items: (Transaction | TransactionInstruction)[]) {
    for (const item of items) this.instructions.push(...(item instanceof Transaction ? item.instructions : [item]));
    return this;
  }
}
