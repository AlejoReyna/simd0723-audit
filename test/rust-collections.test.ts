import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestContext } from 'node:test';
import { linesWith } from './helpers.ts';

const USE = `use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_message::Message;
use solana_nonce::state::Data;
use solana_pubkey::Pubkey;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex, RwLock};
`;
const message = (hash: string): string => `Message::new_with_blockhash(ixs, None, ${hash})`;

const run = (...lines: string[]): string =>
  `pub fn run(stored: &Data, all: &[Data], key: &Pubkey, ixs: &[Instruction]) -> Message {\n    ${lines.join('\n    ')}\n}`;
/** One message for each value. */
const loop = (pattern: string, values: string, hash: string, ...setup: string[]): string =>
  `${run(...setup, 'let mut messages = vec![];', `for ${pattern} in ${values} {`, `    messages.push(${message(hash)}); //~`, '}', 'messages').replace('-> Message', '-> Vec<Message>')}`;
/** A struct that is filled in one method and read in another. */
const pool = (type: string, fill: string, ...take: string[]): string => `struct Pool { free: ${type} }
impl Pool {
    fn fill(&mut self, key: Pubkey, stored: &Data) { ${fill} }
    pub fn next(&mut self, key: &Pubkey, ixs: &[Instruction]) -> Message {
        ${take.join('\n        ')}
    }
}`;
const SLOT = 'struct Slot { key: Pubkey, hash: Hash }';
const LIFETIME = 'enum Lifetime { Fixed(Hash), Seen(Hash), Named { hash: Hash }, Query }';
const LAST = `${message('&hash')} //~`;

/** `//~` marks the line of the expected finding. */
const FLOWS: Record<string, string> = {
  'an array': run('let hashes = [stored.blockhash()];', `${message('&hashes[0]')} //~`),
  'a Vec': run('let hashes = vec![stored.blockhash()];', `${message('&hashes[0]')} //~`),
  'push and pop': run('let mut hashes = Vec::new();', 'hashes.push(stored.blockhash());', `${message('&hashes.pop().unwrap()')} //~`),
  'a VecDeque': run('let mut hashes = VecDeque::new();', 'hashes.push_back(stored.blockhash());', 'let Some(hash) = hashes.pop_front() else { return Message::new(ixs, None) };', LAST),
  'an assigned element': run('let mut hashes = [Hash::new_unique(); 4];', 'hashes[ixs.len()] = stored.blockhash();', `${message('&hashes[0]')} //~`),
  'extend': run('let mut hashes: Vec<Hash> = Vec::new();', 'hashes.extend(all.iter().map(|stored| stored.blockhash()));', `${message('hashes.last().unwrap()')} //~`),
  'iterators': run('let hash = all.iter().filter(|stored| stored.authority == *key).map(|stored| stored.blockhash()).next().unwrap();', LAST),
  'collect': run('let hashes = all.iter().map(|stored| stored.blockhash()).collect::<Vec<_>>();', `${message('&hashes[0]')} //~`),
  'a method given to map': run('let hashes: Vec<Hash> = all.iter().map(Data::blockhash).collect();', `${message('&hashes[0]')} //~`),
  'a function given to map': `fn hash_of(stored: &Data) -> Hash { stored.blockhash() }\n${run('let hashes: Vec<Hash> = all.iter().map(hash_of).collect();', `${message('&hashes[0]')} //~`)}`,
  'chain': run('let hashes: Vec<Hash> = std::iter::once(stored.blockhash()).chain(None).collect();', `${message('&hashes[0]')} //~`),
  'a loop': loop('stored', 'all', '&stored.blockhash()'),
  'a loop over hashes': loop('hash', '&hashes', 'hash', 'let hashes = vec![stored.blockhash()];'),
  'enumerate': loop('(_, (hash, _))', 'pairs.iter().enumerate()', 'hash', 'let pairs = [(stored.blockhash(), key)];'),
  'zip': loop('(_, stored)', 'ixs.iter().zip(all)', '&stored.blockhash()'),
  'while let': loop('hash', 'hashes.pop()', '&hash', 'let mut hashes = vec![stored.blockhash()];').replace('for hash in', 'while let Some(hash) ='),
  'a map': run('let mut hashes = HashMap::new();', 'hashes.insert(key, stored.blockhash());', `${message('&hashes[key]')} //~`),
  'a map from pairs': run('let hashes = HashMap::from([(key, stored.blockhash())]);', `${message('hashes.get(key).unwrap()')} //~`),
  'a collected map': run('let hashes: HashMap<Pubkey, Hash> = all.iter().map(|stored| (stored.authority, stored.blockhash())).collect();', `${message('&hashes[key]')} //~`),
  'a loop over a map': loop('(_, hash)', '&hashes', 'hash', 'let mut hashes = BTreeMap::new();', 'hashes.insert(key, stored.blockhash());'),
  'a lock': run('let shared = Arc::new(Mutex::new(Hash::new_unique()));', '*shared.lock().unwrap() = stored.blockhash();', 'let hash = *shared.lock().unwrap();', LAST),
  'a list in a field': pool('Vec<Hash>', 'self.free.push(stored.blockhash());', 'let hash = self.free.pop().unwrap();', LAST),
  'structs in a field': `${SLOT}\n${pool('Vec<Slot>', 'self.free.push(Slot { key, hash: stored.blockhash() });', 'let slot = self.free.iter().find(|slot| slot.key == *key).unwrap();', `${message('&slot.hash')} //~`)}`,
  'structs updated in place': `${SLOT}\n${pool('Vec<Slot>', 'for slot in self.free.iter_mut() { slot.hash = stored.blockhash(); }', `${message('&self.free[0].hash')} //~`)}`,
  'a guard': pool('Mutex<Vec<Hash>>', 'let mut free = self.free.lock().unwrap(); free.push(stored.blockhash());', 'let hash = self.free.lock().unwrap().remove(0);', LAST),
  'a locked map': pool('RwLock<HashMap<Pubkey, Hash>>', '*self.free.write().unwrap().entry(key).or_default() = stored.blockhash();', 'let hash = self.free.read().unwrap()[key];', LAST),
  'a locked Option': pool('Mutex<Option<Hash>>', 'self.free.lock().unwrap().replace(stored.blockhash());', 'let hash = std::mem::take(&mut *self.free.lock().unwrap()).unwrap();', LAST),
  'a list as an argument': `fn build(ixs: &[Instruction], hashes: &[Hash]) -> Message { ${message('&hashes[0]')} }\n${run('build(ixs, &[stored.blockhash()]) //~')}`,
  'a tuple': `fn load(stored: &Data) -> (Pubkey, Hash) { (stored.authority, stored.blockhash()) }\n${run('let (_, hash) = load(stored);', LAST)}`,
  'an array pattern': run('let [hash, _] = [stored.blockhash(), Hash::new_unique()];', LAST),
  'a struct pattern': `${SLOT}\nfn build(ixs: &[Instruction], Slot { hash, .. }: Slot) -> Message { ${message('&hash')} } //~\n${run('build(ixs, Slot { key: *key, hash: stored.blockhash() })')}`,
  'an enum': `${LIFETIME}\nfn build(ixs: &[Instruction], lifetime: Lifetime) -> Message {\n    let Lifetime::Fixed(hash) = lifetime else { return Message::new(ixs, None) };\n    ${LAST}\n}\n${run('build(ixs, Lifetime::Fixed(stored.blockhash()))')}`,
  'a field of an enum': `${LIFETIME}\nfn build(ixs: &[Instruction], lifetime: Lifetime) -> Message {\n    match lifetime {\n        Lifetime::Named { hash } => ${message('&hash')}, //~\n        _ => Message::new(ixs, None),\n    }\n}\n${run('build(ixs, Lifetime::Named { hash: stored.blockhash() })')}`,
  'a closure that ignores a parameter': run(`let build = |_: &Pubkey, hash: Hash| ${message('&hash')};`, 'build(key, stored.blockhash()) //~'),
  'text': run('let text = stored.blockhash().to_string();', `${message('&text.parse().unwrap()')} //~`),
};

/** A nonce right next to the blockhash that is used. */
const LOOKALIKES: Record<string, string> = {
  'another item of a tuple': run('let (_, hash) = (stored.blockhash(), Hash::default());', LAST),
  'the key of a map': run('let hashes = HashMap::from([(stored.blockhash(), Hash::default())]);', 'let hash = hashes.get(&stored.blockhash()).unwrap();', message('hash')),
  'another list': run('let mut seen = vec![];', 'seen.push(stored.blockhash());', 'let hashes = vec![Hash::default()];', message('&hashes[seen.len()]')),
  'the other side of zip': loop('(hash, stored)', '[Hash::default()].iter().zip(all)', 'hash').replace('//~', 'let _ = stored.blockhash();'),
  'another variant': `${LIFETIME}\nfn build(ixs: &[Instruction], lifetime: Lifetime) -> Message {\n    let Lifetime::Fixed(hash) = lifetime else { return Message::new(ixs, None) };\n    ${message('&hash')}\n}\n${run('build(ixs, Lifetime::Seen(stored.blockhash()));', 'build(ixs, Lifetime::Fixed(Hash::default()))')}`,
  'another variable of the same type': `${SLOT}\npub fn build(client: &solana_rpc_client::rpc_client::RpcClient, key: Pubkey, stored: &Data, ixs: &[Instruction]) -> Message {\n    let used = Slot { key, hash: client.get_latest_blockhash().unwrap() };\n    let mut seen = Slot { key, hash: Hash::default() };\n    seen.hash = stored.blockhash();\n    println!("{}", seen.hash);\n    ${message('&used.hash')}\n}`,
  'an ignored field': `${SLOT}\npub fn build(ixs: &[Instruction], hash: Hash, slot: Slot) -> Message {\n    let Slot { hash: _, .. } = slot;\n    ${message('&hash')}\n}\npub fn load(key: Pubkey, stored: &Data) -> Slot { Slot { key, hash: stored.blockhash() } }`,
};

/** Ways to build a list of instructions, and whether the advance comes first. */
const INSTRUCTIONS: [name: string, isFirst: boolean, code: string][] = [
  ['once and chain', true, 'let ixs = std::iter::once(ADVANCE).chain(rest).collect::<Vec<_>>();'],
  ['Vec::from', true, 'let mut ixs = Vec::from([ADVANCE]);\n    ixs.extend(rest);'],
  ['concat', true, 'let ixs = [vec![ADVANCE], rest].concat();'],
  ['insert at the front', true, 'let mut ixs = rest;\n    ixs.insert(0, ADVANCE);'],
  ['push at the end', false, 'let mut ixs = rest;\n    ixs.push(ADVANCE);'],
  ['chain at the end', false, 'let ixs: Vec<_> = rest.into_iter().chain(std::iter::once(ADVANCE)).collect();'],
];
const send = (instructions: string, hash: string): string => `${USE}use solana_rpc_client::rpc_client::RpcClient;
use solana_system_interface::instruction::advance_nonce_account;
pub fn run(client: &RpcClient, key: &Pubkey, stored: &Data, hash: Hash, rest: Vec<Instruction>) -> Message {
    ${instructions.replace('ADVANCE', 'advance_nonce_account(key, &stored.authority)')}
    Message::new_with_blockhash(&ixs, None, &${hash})
}
`;

const criticalLines = (t: TestContext, code: string): Promise<number[]> => linesWith(t, 'CRITICAL', 'lib.rs', code);

describe('a nonce is followed through', () => {
  for (const [name, code] of Object.entries(FLOWS)) {
    it(name, async (t) => {
      const source = `${USE}${code}\n`;
      assert.deepEqual(await criticalLines(t, source), [source.split('\n').findIndex((line) => line.includes('//~')) + 1]);
      const recent = source.replaceAll('stored.blockhash()', 'Hash::default()').replace('Data::blockhash', '|_| Hash::default()');
      assert.deepEqual(await criticalLines(t, recent), []);
    });
  }
});

describe('a nonce is not mistaken for', () => {
  for (const [name, code] of Object.entries(LOOKALIKES)) {
    it(name, async (t) => {
      assert.deepEqual(await criticalLines(t, `${USE}${code}\n`), []);
    });
  }
});

describe('an advance instruction is followed through', () => {
  for (const [name, isFirst, code] of INSTRUCTIONS) {
    it(name, async (t) => {
      const expect = async (hash: string, severity: 'CRITICAL' | 'HIGH' | 'INFO'): Promise<void> => {
        const source = send(code, hash);
        const line = source.split('\n').findIndex((text) => text.includes('advance_nonce_account(key')) + 1;
        assert.ok((await linesWith(t, severity, 'lib.rs', source)).includes(line), `expected ${severity} on line ${line} with ${hash}`);
      };
      await expect('stored.blockhash()', isFirst ? 'CRITICAL' : 'INFO');
      await expect('client.get_latest_blockhash().unwrap()', 'INFO');
      await expect('hash', isFirst ? 'HIGH' : 'INFO');
    });
  }
});
