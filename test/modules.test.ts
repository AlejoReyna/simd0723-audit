import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { audit } from '../src/audit.ts';
import { tree } from './helpers.ts';

const IMPORT = `import { TransactionMessage } from '@solana/web3.js';\n`;
const REQUIRE = `const { TransactionMessage } = require('@solana/web3.js');\n`;
/** A builder that never mentions nonces, so only its callers show that it is given one. */
const FN = '(payerKey, instructions, hash) { return new TransactionMessage({ payerKey, instructions, recentBlockhash: hash }); }';
const ARROW = '(payerKey, instructions, hash) => new TransactionMessage({ payerKey, instructions, recentBlockhash: hash })';

const caller = (build: string): string =>
  `export async function run(connection, key, instructions) {\n  const stored = await connection.getNonce(key);\n  return ${build}(key, instructions, stored.nonce);\n}\n`;
const commonJsCaller = (build: string): string => caller(build).replace('export async function run', 'exports.run = async function');

/** [how the builder is exported, how the caller gets hold of it, what it calls, any other files] */
type Case = [exported: string, imported: string, called: string, others?: Record<string, string>];

const ES_MODULES: Case[] = [
  [`export function build${FN}`, `import { build } from './build.js';`, 'build'],
  [`export const build = ${ARROW};`, `import { build } from './build';`, 'build'],
  [`export const build = ${ARROW};`, `import { build as make } from './build';`, 'make'],
  [`export const build = ${ARROW};`, `import * as lib from './build';`, 'lib.build'],
  [`const build = ${ARROW};\nexport { build as make };`, `import { make } from './build';`, 'make'],
  [`export default function build${FN}`, `import make from './build';`, 'make'],
  [`export default function ${FN}`, `import build from './build';`, 'build'],
  [`export default ${ARROW};`, `import build from './build';`, 'build'],
  [`const build = ${ARROW};\nexport default build;`, `import make from './build';`, 'make'],
  [`export const lib = { build${FN} };`, `import { lib } from './build';`, 'lib.build'],
  [`function build${FN}\nexport default { build };`, `import lib from './build';`, 'lib.build'],
  [`export class Builder { build${FN} }`, `import { Builder } from './build';`, 'new Builder().build'],
  [`export class Builder { static build${FN} }`, `import { Builder } from './build';`, 'Builder.build'],
  [`export default class { build${FN} }`, `import Builder from './build';\nconst builder = new Builder();`, 'builder.build'],
  [
    `export class Draft {\n  constructor(payerKey, instructions, hash) { this.hash = hash; }\n  build(payerKey, instructions) { return new TransactionMessage({ payerKey, instructions, recentBlockhash: this.hash }); }\n}`,
    `import { Draft } from './build';`,
    'new Draft',
  ],
  [`export const build = ${ARROW};`, `import { build } from './index.js';`, 'build', { 'index.js': `export * from './build.js';` }],
  [`export default function build${FN}`, `import { make } from '.';`, 'make', { 'index.js': `export { default as make } from './build';` }],
  [`export const build = ${ARROW};`, `import { build } from './lib';`, 'build', { 'lib/index.js': `import { build } from '../build';\nexport { build };` }],
];

const COMMON_JS: Case[] = [
  [`exports.build = ${ARROW};`, `const { build } = require('./build.js');`, 'build'],
  [`module.exports.build = function build${FN};`, `const { build: make } = require('./build');`, 'make'],
  [`function build${FN}\nexports.build = build;`, `const { build } = require('./build');`, 'build'],
  [`function build${FN}\nmodule.exports = { build };`, `const { build } = require('./build');`, 'build'],
  [`function build${FN}\nmodule.exports = { build };`, `const lib = require('./build');`, 'lib.build'],
  [`module.exports = { build: ${ARROW} };`, `const lib = require('./build');`, 'lib.build'],
  [`function build${FN}\nmodule.exports = build;`, `const make = require('./build');`, 'make'],
  [`module.exports = ${ARROW};`, `const make = require('./build');`, 'make'],
  [`exports.build = ${ARROW};`, `const { build } = require('./lib');`, 'build', { 'lib/index.js': `module.exports = require('../build');` }],
];

describe('a nonce passed to a builder in another file', () => {
  const cases = [
    ...ES_MODULES.map((entry) => [entry, IMPORT, caller] as const),
    ...COMMON_JS.map((entry) => [entry, REQUIRE, commonJsCaller] as const),
  ];
  for (const [[exported, imported, called, others], header, callWith] of cases) {
    const summary = exported.replace(FN, '() {…}').replace(ARROW, '() => …').replace(/\s+/g, ' ');
    it(`${summary.slice(0, 70)} | ${imported.replace(/\s+/g, ' ')}${others ? ` | ${Object.values(others)[0]!.replace(/\s+/g, ' ')}` : ''}`, async (t) => {
      const call = `${imported}\n${callWith(called)}`;
      const { findings } = await audit('.', { cwd: tree(t, { 'build.js': `${header}${exported}\n`, 'call.js': call, ...others }) });
      const line = call.split('\n').findIndex((text) => text.includes('stored.nonce')) + 1;
      assert.deepEqual(findings.map(({ severity, file, line: at }) => `${severity} ${file}:${at}`), [`CRITICAL call.js:${line}`, `HIGH call.js:${line - 1}`]);
    });
  }
});

const builder = `${IMPORT}export const build = ${ARROW};\n`;
const calls = (specifier: string): string => `import { build } from '${specifier}';\n${caller('build')}`;

describe('packages of the same repository', () => {
  const cases: [specifier: string, files: Record<string, string>][] = [
    ['@acme/tx', { 'src/index.ts': `export * from './build.js';\n`, 'src/build.ts': builder }],
    ['@acme/tx', { 'index.js': builder }],
    ['@acme/tx/build', { 'src/build.ts': builder }],
    ['@acme/tx/build.js', { 'build.js': builder }],
    ['@acme/tx/dist/src/build', { 'src/build.ts': builder }],
    ['acme-tx', { 'src/index.tsx': builder }],
  ];
  for (const [specifier, files] of cases) {
    it(`resolves ${specifier} to ${Object.keys(files).join(' and ')}`, async (t) => {
      const root = tree(t, {
        ...Object.fromEntries(Object.entries(files).map(([path, text]) => [`packages/tx/${path}`, text])),
        'packages/tx/package.json': JSON.stringify({ name: specifier.match(/^(@acme\/tx|acme-tx)/)![0] }),
        'apps/bot/call.ts': calls(specifier),
        'apps/bot/package.json': '{ not json',
      });
      const { findings } = await audit('.', { cwd: root });
      assert.deepEqual(findings.map(({ severity, file }) => `${severity} ${file}`), ['CRITICAL apps/bot/call.ts', 'HIGH apps/bot/call.ts']);
    });
  }
});

describe('path aliases', () => {

  for (const specifier of ['@/tx/build', '~/tx/build.js', 'src/tx/build']) {
    it(`resolves ${specifier}`, async (t) => {
      const { findings } = await audit('.', { cwd: tree(t, { 'src/tx/build.ts': builder, 'src/jobs/call.ts': calls(specifier) }) });
      assert.deepEqual(findings.map(({ severity, file }) => `${severity} ${file}`), ['CRITICAL src/jobs/call.ts', 'HIGH src/jobs/call.ts']);
    });
  }

  it('prefers the nearest file in a monorepo, and does not guess between equals', async (t) => {
    const other = 'export const build = (...unrelated) => unrelated;\n// recentBlockhash\n';
    const root = tree(t, {
      'apps/a/src/build.ts': builder,
      'apps/a/src/call.ts': calls('@/build'),
      'apps/b/src/build.ts': other,
      'apps/b/src/call.ts': calls('@/build'),
      'scripts/call.ts': calls('@/build'),
    });
    const { findings } = await audit('.', { cwd: root });
    assert.deepEqual(findings.filter(({ severity }) => severity === 'CRITICAL').map(({ file }) => file), ['apps/a/src/call.ts']);
  });
});
