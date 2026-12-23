import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestContext } from 'node:test';
import { linesWith } from './helpers.ts';

const USE = `use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_message::Message;
use solana_nonce::state::Data;
`;
/** Builders that never mention nonces, so only their callers show that they are given one. */
const FN = 'fn build(ixs: &[Instruction], hash: Hash) -> Message { Message::new_with_blockhash(ixs, None, &hash) }';
const METHOD = FN.replace('(', '(&self, ');
const DRAFT = `struct Draft { hash: Hash }
impl Draft {
    fn new(hash: Hash) -> Self { Self { hash } }
    fn hash(mut self, hash: Hash) -> Self { self.hash = hash; self }
    fn build(&self, ixs: &[Instruction]) -> Message { Message::new_with_blockhash(ixs, None, &self.hash) }
}`;

const run = (body: string): string => `pub fn run(stored: &Data, ixs: &[Instruction]) -> Message {\n    ${body}\n}`;

/** `//~` marks the line of the expected finding. */
const FLOWS: Record<string, string> = {
  'a function': `${FN}\n${run('build(ixs, stored.blockhash()) //~')}`,
  'a function further down': `${run('build(ixs, stored.blockhash()) //~')}\n${FN}`,
  'a reference': `${FN.replace('hash: Hash', 'hash: &Hash').replace('&hash', 'hash')}\n${run('build(ixs, &stored.blockhash()) //~')}`,
  'a generic function': `${FN.replace('build', 'build<T>')}\n${run('build::<u8>(ixs, stored.blockhash()) //~')}`,
  'two functions': `${FN}\nfn wrap(ixs: &[Instruction], value: Hash) -> Message { build(ixs, value) }\n${run('wrap(ixs, stored.blockhash()) //~')}`,
  'a module': `mod tx {\n    use super::*;\n    pub ${FN}\n}\n${run('tx::build(ixs, stored.blockhash()) //~')}`,
  'super::': `${FN}\nmod jobs {\n    use super::*;\n    ${run('super::build(ixs, stored.blockhash()) //~')}\n}`,
  'an associated function': `struct Tx;\nimpl Tx { ${FN} }\n${run('Tx::build(ixs, stored.blockhash()) //~')}`,
  'Self::': `struct Tx;\nimpl Tx {\n    ${FN}\n    ${run('Self::build(ixs, stored.blockhash()) //~')}\n}`,
  'a method': `struct Tx;\nimpl Tx { ${METHOD} }\n${run('Tx.build(ixs, stored.blockhash()) //~')}`,
  'a trait method': `trait Build { ${METHOD.replace(/ \{.*/, ';')} }\nstruct Tx;\nimpl Build for Tx { ${METHOD} }\n${run('Tx.build(ixs, stored.blockhash()) //~')}`,
  'a method of a field': `struct Tx;\nimpl Tx { ${METHOD} }\nstruct App { tx: Tx }\nimpl App {\n    ${run('self.tx.build(ixs, stored.blockhash()) //~').replace('(', '(&self, ')}\n}`,
  'a method of a locked value': `struct Tx;\nimpl Tx { ${METHOD} }\npub fn run(tx: std::sync::MutexGuard<'_, Tx>, stored: &Data, ixs: &[Instruction]) -> Message {\n    tx.build(ixs, stored.blockhash()) //~\n}`,
  'a method of another Self': `struct Log;\nimpl Log { fn build(&self, ixs: &[Instruction], hash: Hash) -> usize { println!("{hash}"); ixs.len() } }\nstruct Tx;\nimpl Tx {\n    ${METHOD}\n    ${run('other.build(ixs, stored.blockhash()) //~').replace('(', '(other: &Self, ')}\n}`,
  'a default method of a trait': `trait Build { ${METHOD} }\nstruct Tx;\nimpl Build for Tx {}\n${run('Tx.build(ixs, stored.blockhash()) //~')}`,
  'a blanket impl': `trait Build { ${METHOD.replace(/ \{.*/, ';')} }\nimpl<T: Clone> Build for T { ${METHOD} }\npub fn run(key: &String, stored: &Data, ixs: &[Instruction]) -> Message {\n    key.build(ixs, stored.blockhash()) //~\n}`,
  'a closure': run('let build = |ixs: &[Instruction], hash: Hash| Message::new_with_blockhash(ixs, None, &hash);\n    build(ixs, stored.blockhash()) //~'),
  'a closure over an Option': `${FN}\npub fn run(stored: Option<&Data>, ixs: &[Instruction]) -> Option<Message> {\n    stored.map(|stored| build(ixs, stored.blockhash())) //~\n}`,
  'a return value': `fn load(stored: &Data) -> Hash { stored.blockhash() }\n${run('let hash = load(stored);\n    Message::new_with_blockhash(ixs, None, &hash) //~')}`,
  'an early return': `fn load(stored: Option<&Data>) -> Hash {\n    if let Some(stored) = stored { return stored.blockhash(); }\n    Hash::default()\n}\n${run('let hash = load(Some(stored));\n    Message::new_with_blockhash(ixs, None, &hash) //~')}`,
  'a Result': `fn load(stored: &Data) -> Result<Hash, String> { Ok(stored.blockhash()) }\n${run('let hash = load(stored).unwrap();\n    Message::new_with_blockhash(ixs, None, &hash) //~')}`,
  'a struct': `${DRAFT.replace('&self.hash) }', '&self.hash) } //~')}\n${run('Draft { hash: stored.blockhash() }.build(ixs)')}`,
  'a nested struct': `struct Lifetime { hash: Hash }\nstruct Tx { lifetime: Lifetime }\nimpl Tx {\n    fn build(&self, ixs: &[Instruction]) -> Message { Message::new_with_blockhash(ixs, None, &self.lifetime.hash) } //~\n}\n${run('Tx { lifetime: Lifetime { hash: stored.blockhash() } }.build(ixs)')}`,
  'a tuple struct': `struct Lifetime(Hash);\nfn build(ixs: &[Instruction], lifetime: Lifetime) -> Message { Message::new_with_blockhash(ixs, None, &lifetime.0) } //~\n${run('build(ixs, Lifetime(stored.blockhash()))')}`,
  'an assigned field': `${run('let mut draft = make();\n    draft.hash = stored.blockhash();\n    draft.build(ixs)')}\nfn make() -> Draft { Draft::new(Hash::default()) }\n${DRAFT.replace('&self.hash) }', '&self.hash) } //~')}`,
  'a field changed later': `struct Draft { hash: Hash }\npub fn run(client: &solana_rpc_client::rpc_client::RpcClient, stored: &Data, ixs: &[Instruction]) -> Message {\n    let mut draft = Draft { hash: client.get_latest_blockhash().unwrap() };\n    if ixs.len() > 1 { draft.hash = stored.blockhash(); }\n    Message::new_with_blockhash(ixs, None, &draft.hash) //~\n}`,
  'a field set by another function': `struct Draft { hash: Hash }\nfn fill(draft: &mut Draft, stored: &Data) { draft.hash = stored.blockhash(); }\n${run('let mut draft = Draft { hash: Hash::default() };\n    fill(&mut draft, stored);\n    Message::new_with_blockhash(ixs, None, &draft.hash) //~')}`,
  'a constructor': `${DRAFT}\n${run('Draft::new(stored.blockhash()).build(ixs) //~')}`,
  'a setter': `${DRAFT}\n${run('Draft::new(Hash::default()).hash(stored.blockhash()).build(ixs) //~')}`,
};

/** Code that also gives a nonce to something other than a transaction. */
const SHOW = 'fn build(ixs: &[Instruction], hash: Hash) -> Message { println!("{hash}"); Message::new(ixs, None) }';
const LOOKALIKES: Record<string, string> = {
  'two types with the same method': `struct Log;\nstruct Tx;\nimpl Log { ${SHOW.replace('(', '(&self, ')} }\nimpl Tx { ${METHOD} }\n${run('let log = Log;\n    let tx = Tx;\n    log.build(ixs, stored.blockhash());\n    tx.build(ixs, Hash::default())')}`,
  'two modules with the same function': `mod log { use super::*; pub ${SHOW} }\nmod tx { use super::*; pub ${FN} }\n${run('log::build(ixs, stored.blockhash());\n    tx::build(ixs, Hash::default())')}`,
  'two closures': run('let show = |hash: Hash| println!("{hash}");\n    let build = |hash: Hash| Message::new_with_blockhash(ixs, None, &hash);\n    show(stored.blockhash());\n    build(Hash::default())'),
  'a method of the same name on a foreign type': `use std::collections::HashSet;\nstruct Tx;\nimpl Tx { fn insert(&self, hash: Hash) -> Message { Message::new_with_blockhash(&[], None, &hash) } }\npub fn remember(seen: &mut HashSet<Hash>, stored: &Data) { seen.insert(stored.blockhash()); }\npub fn build(tx: &Tx) -> Message { tx.insert(Hash::default()) }`,
  'two structs with the same field': `struct Cache { hash: Hash }\npub fn remember(stored: &Data) -> Cache { Cache { hash: stored.blockhash() } }\n${DRAFT}\npub fn build(ixs: &[Instruction]) -> Message { Draft { hash: Hash::default() }.build(ixs) }`,
  'two values of the same struct': `struct Draft { hash: Hash }\npub fn remember(stored: &Data) -> Draft { Draft { hash: stored.blockhash() } }\nfn build(ixs: &[Instruction], hash: Hash) -> Message {\n    let draft = Draft { hash };\n    Message::new_with_blockhash(ixs, None, &draft.hash)\n}\n${run('build(ixs, Hash::default())')}`,
  'values of unknown types with the same field': `use super::{cache, draft};\npub fn remember(stored: &Data) { cache().hash = stored.blockhash(); }\npub fn build(ixs: &[Instruction]) -> Message { Message::new_with_blockhash(ixs, None, &draft().hash) }`,
};

const criticalLines = (t: TestContext, code: string): Promise<number[]> => linesWith(t, 'CRITICAL', 'lib.rs', code);

describe('a nonce that reaches a Rust message through', () => {
  for (const [name, code] of Object.entries(FLOWS)) {
    it(name, async (t) => {
      const source = `${USE}${code}\n`;
      assert.deepEqual(await criticalLines(t, source), [source.split('\n').findIndex((line) => line.includes('//~')) + 1]);
      assert.deepEqual(await criticalLines(t, source.replace(/stored\.blockhash\(\)/, 'Hash::default()')), []);
    });
  }
});

describe('a nonce and a recent blockhash in one Rust file are told apart for', () => {
  for (const [name, code] of Object.entries(LOOKALIKES)) {
    it(name, async (t) => {
      assert.deepEqual(await criticalLines(t, `${USE}${code}\n`), []);
      const swapped = code.replace('stored.blockhash()', '@').replace(/Hash::default\(\)/, 'stored.blockhash()').replace('@', 'Hash::default()');
      if (code.includes('fn run')) assert.equal((await criticalLines(t, `${USE}${swapped}\n`)).length, 1);
    });
  }
});
