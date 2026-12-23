import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { linesWith } from './helpers.ts';

/** Generated code can repeat itself thousands of times. These would take minutes, or all memory, without care. */
const TIMES = 1000;
const repeat = (line: (index: number) => string, times = TIMES): string => Array.from({ length: times }, (_, index) => `${line(index)}\n`).join('');

const js = (body: string): string => `import { Connection, PublicKey, SystemProgram, Transaction, TransactionMessage } from '@solana/web3.js';
export async function run(connection: Connection, key: PublicKey, send: (value: unknown) => void) {
const stored = (await connection.getNonce(key))!;
${body}}
`;
const rust = (body: string): string => `use solana_message::Message;
use solana_nonce::state::Data;
use solana_system_interface::instruction::advance_nonce_account;
pub fn run(stored: &Data, key: &Pubkey, ixs: &[Instruction]) {
${body}}
`;
const jsMessage = (hash: string): string => `send(new TransactionMessage({ payerKey: key, instructions: [], recentBlockhash: ${hash} }));`;
const rustMessage = (hash: string): string => `send(Message::new_with_blockhash(ixs, None, ${hash}));`;

/** Variables that are assigned lists of each other. */
const WEB = 40;
const others = (index: number): string => `v${(index * 7 + 1) % WEB}, v${(index * 11 + 3) % WEB}`;

const CASES: [name: string, file: string, code: string, findings: number][] = [
  ['one list in JavaScript', 'a.ts', js(`const list: string[] = [];\n${repeat((i) => `list.push(stored.nonce); ${jsMessage(`list[${i}]!`)}`)}`), TIMES],
  ['one list in Rust', 'a.rs', rust(`let mut list = vec![];\n${repeat((i) => `list.push(stored.blockhash()); ${rustMessage(`&list[${i}]`)}`)}`), TIMES],
  ['one transaction in JavaScript', 'a.ts', js(`const tx = new Transaction();\n${repeat(() => 'tx.add(SystemProgram.nonceAdvance({ noncePubkey: key, authorizedPubkey: key }));\ntx.recentBlockhash = stored.nonce;')}`), TIMES + 1],
  ['one instruction list in Rust', 'a.rs', rust(`let mut list = vec![];\n${repeat(() => 'list.push(advance_nonce_account(key, key));\nsend(Message::new_with_blockhash(&list, None, &stored.blockhash()));')}`), TIMES + 1],
  ['a web of variables in JavaScript', 'a.ts', js(`${repeat((i) => `let v${i}: any;`, WEB)}${repeat((i) => `v${i} = [${others(i)}, stored.nonce];`, WEB)}${repeat((i) => jsMessage(`v${i % WEB}[2]`))}`), TIMES],
  ['a web of variables in Rust', 'a.rs', rust(`${repeat((i) => `let mut v${i} = vec![];`, WEB)}${repeat((i) => `v${i} = vec![${others(i)}, stored.blockhash()];`, WEB)}${repeat((i) => rustMessage(`&v${i % WEB}[2]`))}`), TIMES],
];

describe('repetitive code is audited in seconds:', () => {
  for (const [name, file, code, findings] of CASES) {
    it(name, { timeout: 30_000 }, async (t) => {
      assert.equal((await linesWith(t, 'CRITICAL', file, code)).length, findings);
    });
  }
});
