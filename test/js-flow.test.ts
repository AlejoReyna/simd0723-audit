import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestContext } from 'node:test';
import { linesWith } from './helpers.ts';

const HEADER = `import { Connection, PublicKey, TransactionInstruction, TransactionMessage } from '@solana/web3.js';
interface Params { payerKey: PublicKey; instructions: TransactionInstruction[]; hash: string }
interface Nested { payerKey: PublicKey; instructions: TransactionInstruction[]; lifetime: { hash: string } }
`;
/** Builders that never mention nonces, so only their callers show that they are given one. */
const BUILD = 'const build = ({ payerKey, instructions, hash }: Params) => new TransactionMessage({ payerKey, instructions, recentBlockhash: hash });';
const DOTTED = 'function build(params: Params) { return new TransactionMessage({ ...params, recentBlockhash: params.hash }); }';
const NESTED = 'const build = ({ lifetime, ...rest }: Nested) => new TransactionMessage({ ...rest, recentBlockhash: lifetime.hash });';
const LIST = 'const build = (rest: Omit<Params, "hash">, hashes: string[], i: number) => new TransactionMessage({ ...rest, recentBlockhash: hashes[i]! });';

const run = (...lines: string[]): string =>
  `export async function run(connection: Connection, key: PublicKey, keys: PublicKey[], rest: Omit<Params, 'hash'>) {
  const stored = (await connection.getNonce(key))!;
  const latest = await connection.getLatestBlockhash();
  ${lines.join('\n  ')}
}`;
const message = (hash: string): string => `return new TransactionMessage({ ...rest, recentBlockhash: ${hash} }); //~`;

/** `//~` marks the line of the expected finding. */
const FLOWS: Record<string, string> = {
  'an object in the call': `${BUILD}\n${run('return build({ ...rest, hash: stored.nonce }); //~')}`,
  'an object in a variable': `${BUILD}\n${run('const params = { ...rest, hash: stored.nonce };', 'return build(params); //~')}`,
  'an object read with a dot': `${DOTTED}\n${run('const params = { ...rest, hash: stored.nonce };', 'return build(params); //~')}`,
  'a spread object': `${BUILD}\n${run('const lifetime = { hash: stored.nonce };', 'return build({ ...rest, ...lifetime }); //~')}`,
  'a property assigned later': `${BUILD}\n${run("const params: Params = { ...rest, hash: '' };", 'params.hash = stored.nonce;', 'return build(params); //~')}`,
  'a property changed later': run('const params: Params = { ...rest, hash: latest.blockhash };', 'if (keys.length > 0) params.hash = stored.nonce; //~', 'return new TransactionMessage({ ...rest, recentBlockhash: params.hash });'),
  'a property of any': run('const state: any = {};', 'state.hash = stored.nonce;', message('state.hash')),
  'a property in brackets': run('const state: Record<string, string> = {};', "state['hash'] = stored.nonce;", message("state['hash']!")),
  'a nested object': `${NESTED}\n${run('return build({ ...rest, lifetime: { hash: stored.nonce } }); //~')}`,
  'a nested object in a variable': `${NESTED}\n${run('const lifetime = { hash: stored.nonce };', 'return build({ ...rest, lifetime }); //~')}`,
  'a list in the call': `${LIST}\n${run('return build(rest, [stored.nonce], 0); //~')}`,
  'a list in a variable': `${LIST}\n${run('const hashes = [stored.nonce];', 'return build(rest, hashes, 0); //~')}`,
  'an index': run('const hashes = [stored.nonce];', message('hashes[0]!')),
  'an unknown index': run('const hashes = [stored.nonce];', message('hashes[keys.length]!')),
  'a spread list': run('const hashes = [stored.nonce];', message('[...hashes][0]!')),
  'a growing list': run('let hashes: string[] = [];', 'hashes = [...hashes, stored.nonce];', message('hashes[0]!')),
  'push and pop': run('const hashes: string[] = [];', 'hashes.push(stored.nonce);', message('hashes.pop()!')),
  'an assigned element': run('const hashes: string[] = [];', 'hashes[keys.length] = stored.nonce;', message('hashes.at(-1)!')),
  'a Map': run('const hashes = new Map<PublicKey, string>();', 'hashes.set(key, stored.nonce);', message('hashes.get(key)!')),
  'map and find': run('const hashes = keys.map((id) => ({ id, value: stored.nonce }));', message('hashes.find(({ id }) => id.equals(key))!.value')),
  'a callback': run('return [stored.nonce].map((hash) => new TransactionMessage({ ...rest, recentBlockhash: hash })); //~'),
  'a named callback': `const same = (hash: string) => hash;\n${run('const hashes = [stored.nonce].map(same);', message('hashes[0]!'))}`,
  'a loop': run('const messages = [];', 'for (const hash of [stored.nonce]) messages.push(new TransactionMessage({ ...rest, recentBlockhash: hash })); //~', 'return messages;'),
  'objects in a list': run('const pool: { hash: string }[] = [];', 'pool.push({ hash: stored.nonce });', message('pool.shift()!.hash')),
  'pairs in a list': run('const pool: [PublicKey, string][] = [];', 'pool.push([key, stored.nonce]);', 'const [, hash] = pool.shift()!;', message('hash')),
  'pairs from a callback': run('const pool = keys.map((id): [PublicKey, string] => [id, stored.nonce]).filter(([id]) => id.equals(key));', message('pool[0]![1]')),
  'objects from a filtered list': run('const pool = keys.map((id) => ({ id, hash: stored.nonce })).filter(({ id }) => id.equals(key));', message('pool[0]!.hash')),
  'a list of lists': run('const pool = [[stored.nonce]];', message('pool.flat()[0]!')),
  'an object used as a map': run('const pool: Record<string, string> = { one: stored.nonce };', message('pool[key.toBase58()]!')),
  'Object.values': run('const hashes = { one: stored.nonce };', message('Object.values(hashes)[0]!')),
  'Promise.all': run('const [hash] = await Promise.all([stored.nonce]);', message('hash')),
};

/** A nonce right next to the blockhash that is used. */
const LOOKALIKES: Record<string, string> = {
  'another property': `${BUILD}\n${run('const params = { ...rest, hash: latest.blockhash, other: stored.nonce };', 'return build(params);')}`,
  'another object of the same type': run('const used: Params = { ...rest, hash: latest.blockhash };', "const seen: Params = { ...rest, hash: '' };", 'seen.hash = stored.nonce;', 'console.log(seen.hash);', message('used.hash')),
  'an object of the same type elsewhere': `export function build(rest: Omit<Params, 'hash'>, blockhash: string) {
  const params: Params = { ...rest, hash: blockhash };
  return new TransactionMessage({ ...rest, recentBlockhash: params.hash });
}
${run('const seen: Params = { ...rest, hash: "" };', 'seen.hash = stored.nonce;', 'console.log(seen.hash);', 'return build(rest, latest.blockhash);')}`,
};

/** Following values through any of these must come to an end. */
const CYCLES = `
const use = (recentBlockhash: any) => new TransactionMessage({ payerKey: PublicKey.default, instructions: [], recentBlockhash });
export function spread() { let list: any[] = []; list = [...list, 1]; return use(list[0]); }
export function mutual() { let x: any[] = [], y: any[] = []; x = [...y]; y = [...x]; return use(x[0]); }
export function nested() { let list: any = [1]; list = [list]; return use(list[0][0][0]); }
export function loop() { const list: any = []; for (const item of list) list.push(item); return use(list[0]); }
export function mapped() { let list: any = []; list = list.map((item: any) => item).filter(Boolean); return use(list.at(0)); }
export function map() { const map = new Map<any, any>(); map.set(map, map.get(map)); return use(map.get(map)); }
export function self() { const node: any = {}; node.self = node; node.list = [node]; return use(node.self.list[0].self.hash); }
export function swapped() { let [x, y]: any[] = []; [x, y] = [y, x]; return use(x); }
export function promise() { let value: any = Promise.resolve(); value = value.then((result: any) => result); return use(value); }
export function linked(node: any): any { return use(node.hash) && linked(node.next); }
export function wrapped(node: any): any { return use(node.hash) && wrapped({ hash: node.next, next: node }); }
export function rotated(list: any): any { return use(list[0]) && rotated([list[1], ...list]); }
`;

const criticalLines = (t: TestContext, code: string): Promise<number[]> => linesWith(t, 'CRITICAL', 'a.ts', code);

describe('a nonce that reaches a JavaScript message through', () => {
  for (const [name, code] of Object.entries(FLOWS)) {
    it(name, async (t) => {
      const source = `${HEADER}${code}\n`;
      assert.deepEqual(await criticalLines(t, source), [source.split('\n').findIndex((line) => line.includes('//~')) + 1]);
      assert.deepEqual(await criticalLines(t, source.replaceAll('stored.nonce', 'latest.blockhash')), []);
    });
  }

});

describe('a nonce is not mistaken for a JavaScript value in', () => {
  for (const [name, code] of Object.entries(LOOKALIKES)) {
    it(name, async (t) => {
      assert.deepEqual(await criticalLines(t, `${HEADER}${code}\n`), []);
      const swapped = code.replace('stored.nonce', '@').replace('latest.blockhash', 'stored.nonce').replace('@', 'latest.blockhash');
      assert.equal((await criticalLines(t, `${HEADER}${swapped}\n`)).length, 1);
    });
  }
});

it('values that contain themselves are followed only once', async (t) => {
  assert.deepEqual(await criticalLines(t, `// nonce\n${HEADER}${CYCLES}`), []);
});
