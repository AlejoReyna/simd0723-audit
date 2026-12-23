import assert from 'node:assert/strict';
import { chmodSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestContext } from 'node:test';
import { audit } from '../src/audit.ts';
import { CRITICAL_RS, CRITICAL_TS, tree } from './helpers.ts';

async function filesWithFindings(t: TestContext, files: Record<string, string>, path = '.'): Promise<string[]> {
  const { findings } = await audit(path, { cwd: tree(t, files) });
  return [...new Set(findings.map(({ file }) => file))].sort();
}

describe('which files are audited', () => {
  it('covers every JavaScript, TypeScript and Rust extension', async (t) => {
    const names = ['a.ts', 'b.tsx', 'c.mts', 'd.cts', 'e.js', 'f.jsx', 'g.mjs', 'h.cjs'];
    const files = Object.fromEntries(names.map((name) => [name, CRITICAL_TS]));
    assert.deepEqual(await filesWithFindings(t, { ...files, 'i.rs': CRITICAL_RS, 'j.py': CRITICAL_TS, 'k.md': CRITICAL_TS }), [...names, 'i.rs']);
  });

  it('skips dependencies, declarations and minified files', async (t) => {
    const found = await filesWithFindings(t, {
      'node_modules/dep/index.js': CRITICAL_TS,
      'packages/a/node_modules/dep/index.js': CRITICAL_TS,
      '.git/hooks/a.js': CRITICAL_TS,
      '.next/server/a.js': CRITICAL_TS,
      'types/a.d.ts': CRITICAL_TS,
      'public/a.min.js': CRITICAL_TS,
      'src/a.ts': CRITICAL_TS,
    });
    assert.deepEqual(found, ['src/a.ts']);
  });

  it('skips build output only next to the manifest that produces it', async (t) => {
    const found = await filesWithFindings(t, {
      'Cargo.toml': '',
      'target/package/a.rs': CRITICAL_RS,
      'web/package.json': '{}',
      'web/dist/a.js': CRITICAL_TS,
      'web/build/a.js': CRITICAL_TS,
      'web/src/build/a.ts': CRITICAL_TS,
      'web/src/target/a.ts': CRITICAL_TS,
    });
    assert.deepEqual(found, ['web/src/build/a.ts', 'web/src/target/a.ts']);
  });

  it('skips crates copied in by `cargo vendor`', async (t) => {
    const found = await filesWithFindings(t, {
      'third_party/solana-message/.cargo-checksum.json': '{}',
      'third_party/solana-message/src/lib.rs': CRITICAL_RS,
      'third_party/ours/src/lib.rs': CRITICAL_RS,
    });
    assert.deepEqual(found, ['third_party/ours/src/lib.rs']);
  });

  it('audits a single file, even one it would skip on the way', async (t) => {
    assert.deepEqual(await filesWithFindings(t, { 'node_modules/dep/index.js': CRITICAL_TS }, 'node_modules/dep/index.js'), ['node_modules/dep/index.js']);
  });

  it('does not follow symbolic links', async (t) => {
    const root = tree(t, { 'src/a.ts': CRITICAL_TS });
    symlinkSync('.', join(root, 'src/loop'));
    symlinkSync('a.ts', join(root, 'src/b.ts'));
    symlinkSync('missing.ts', join(root, 'src/broken.ts'));
    const { findings } = await audit('.', { cwd: root });
    assert.deepEqual(findings.map(({ file }) => file), ['src/a.ts']);
  });

  it('fails instead of skipping a file it cannot read', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const root = tree(t, { 'src/a.ts': CRITICAL_TS });
    chmodSync(join(root, 'src/a.ts'), 0);
    await assert.rejects(audit('.', { cwd: root }), /EACCES.*src\/a\.ts/);
  });

  it('parses only files that matter', async (t) => {
    const builder = `import { TransactionMessage } from '@solana/web3.js';\nexport const build = (payerKey, instructions, hash) => new TransactionMessage({ payerKey, instructions, recentBlockhash: hash });\n`;
    const caller = `import { build } from './build';\nexport const run = async (connection, key, ixs) => build(key, ixs, (await connection.getNonce(key)).nonce);\n`;
    const unrelated = 'export const x = 1;\n';

    const alone = await audit('.', { cwd: tree(t, { 'build.ts': builder, 'x.ts': unrelated }) });
    assert.deepEqual([alone.filesScanned, alone.filesAnalyzed], [2, 0]);

    // The builder mentions no nonces, but it is where the caller's nonce becomes a lifetime.
    const together = await audit('.', { cwd: tree(t, { 'build.ts': builder, 'call.ts': caller, 'x.ts': unrelated }) });
    assert.deepEqual([together.filesScanned, together.filesAnalyzed], [3, 2]);
    assert.deepEqual(together.findings.map(({ severity, file, line }) => `${severity} ${file}:${line}`), ['CRITICAL call.ts:2', 'HIGH call.ts:2']);
  });
});

describe('files that only re-export', () => {
  const builder = `import { TransactionMessage } from '@solana/web3.js';\nexport const build = (payerKey, instructions, hash) => new TransactionMessage({ payerKey, instructions, recentBlockhash: hash });\n`;
  const caller = `import { build } from './lib';\nexport const run = async (connection, key, ixs) => build(key, ixs, (await connection.getNonce(key)).nonce);\n`;

  it('are followed, but not counted as analysed', async (t) => {
    const { findings, filesScanned, filesAnalyzed } = await audit('.', {
      cwd: tree(t, { 'call.ts': caller, 'lib/index.ts': `export * from './build';\n`, 'lib/build.ts': builder, 'other/index.ts': 'export {};\n' }),
    });
    assert.deepEqual(findings.map(({ severity, file, line }) => `${severity} ${file}:${line}`), ['CRITICAL call.ts:2', 'HIGH call.ts:2']);
    assert.deepEqual([filesScanned, filesAnalyzed], [4, 2]);
  });

  it('are not parsed unless something imports them', async (t) => {
    const { notices } = await audit('.', { cwd: tree(t, { 'a.ts': CRITICAL_TS, 'lib/index.ts': `export * from './x';\nexport const = ;\n` }) });
    assert.deepEqual(notices, []);
  });
});

describe('notices', () => {
  const noticesFor = async (t: TestContext, files: Record<string, string>) => (await audit('.', { cwd: tree(t, files) })).notices;

  it('say when there was nothing to audit', async (t) => {
    const message = 'no JavaScript, TypeScript or Rust files found';
    assert.deepEqual(await noticesFor(t, { 'nonce.py': 'nonce = 1\n' }), [{ file: '.', message }]);
    const root = tree(t, { 'app/a.ts': CRITICAL_TS });
    assert.deepEqual((await audit('app', { cwd: root, ignore: ['*.ts'] })).notices, [{ file: 'app', message }]);
    assert.deepEqual((await audit('app', { cwd: root })).notices, []);
  });

  it('name files that mention nonces but were too large or minified to analyse', async (t) => {
    const notices = await noticesFor(t, {
      'bundle.js': `/* nonce */${'x();'.repeat(1000)}`,
      'long-strings.ts': `// nonce\nexport const hex = '${'0'.repeat(5000)}';\n`,
      'huge.ts': `// nonce\n${'x();\n'.repeat(500_000)}`,
      'huge-but-unrelated.ts': 'x();\n'.repeat(500_000),
    });
    assert.deepEqual(notices, [
      { file: 'bundle.js', message: 'mentions nonces but was not analysed: looks minified or bundled' },
      { file: 'huge.ts', message: 'mentions nonces but was not analysed: larger than 2 MB' },
    ]);
  });

  it('name files nested too deeply to follow, without giving up on the others', async (t) => {
    const deep = `export const total = ${'1 + '.repeat(20_000)}1;\n`.replace(/(1 \+ ){20}/g, '$&\n');
    const files = { 'b.ts': CRITICAL_TS, 'd.rs': CRITICAL_RS };
    const alone = await audit('.', { cwd: tree(t, files) });
    const { findings, notices, filesScanned, filesAnalyzed } = await audit('.', {
      cwd: tree(t, {
        ...files,
        'a.ts': CRITICAL_TS + deep,
        'c.rs': `${CRITICAL_RS}fn deep() { ${'{'.repeat(20_000)}${'}'.repeat(20_000)} }\n`,
        'lib/index.ts': deep,
      }),
    });
    assert.deepEqual(findings, alone.findings);
    assert.deepEqual(notices, ['a.ts', 'lib/index.ts', 'c.rs'].map((file) => ({ file, message: 'not analysed: nested too deeply' })));
    assert.deepEqual([filesScanned, filesAnalyzed], [5, 2]);
  });

  it('name files with syntax errors, which are still analysed', async (t) => {
    const root = tree(t, { 'a.ts': `${CRITICAL_TS}export const = ;\n`, 'b.rs': `${CRITICAL_RS}fn broken( {\n` });
    const { findings, notices } = await audit('.', { cwd: root });
    assert.deepEqual(findings.map(({ file }) => file), ['a.ts', 'b.rs']);
    const message = 'parsed with syntax errors; findings may be incomplete';
    assert.deepEqual(notices, [{ file: 'a.ts', message }, { file: 'b.rs', message }]);
  });
});
