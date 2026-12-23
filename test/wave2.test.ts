import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { lineHashes } from '../src/fingerprint.ts';
import type { Finding, Notice } from '../src/types.ts';
import { CRITICAL_RS, CRITICAL_TS, FIXTURES, HIGH_TS, INFO_TS, tree } from './helpers.ts';

/** The build, unless `SIMD0723_CLI` names another one, such as the one installed from the packed tarball. */
const CLI = resolve(process.env['SIMD0723_CLI'] ?? 'dist/cli.js');

function run(args: string[], cwd: string, nodeArgs: string[] = []) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [...nodeArgs, CLI, ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
  assert.ifError(error);
  return { status, stdout, stderr };
}

/** For the many runs that do not depend on one another. */
const start = async (args: string[], cwd: string): Promise<{ status: number; stdout: string }> => {
  try {
    return { status: 0, stdout: (await promisify(execFile)(process.execPath, [CLI, ...args], { cwd })).stdout };
  } catch (error) {
    const { code, stdout } = error as { code: number; stdout: string };
    return { status: code, stdout };
  }
};

interface Json {
  findings: Finding[];
  notices: Notice[];
  summary: { failed: boolean; complete: boolean };
}
const json = (stdout: string): Json => JSON.parse(stdout);

/** Minified, so it is not analysed. */
const MINIFIED = `const nonce=1;${'x();'.repeat(20_000)}`;
const WEB3 = `import { Connection, NonceAccount, SystemProgram, Transaction, TransactionMessage } from '@solana/web3.js';\n`;
const SDK = `use solana_sdk::{hash::Hash, instruction::Instruction, message::Message, nonce::state::Data, pubkey::Pubkey, system_instruction};\n`;
const CONSUME = `import { getConsumeNonceInstruction } from '@solana-program/programmatic-signer';\n`;

describe('exit code of an audit that is not complete', () => {
  for (const [name, files, message] of [
    ['a minified file', { 'app.js': MINIFIED }, /minified/],
    ['a file over 2 MB', { 'big.ts': `// nonce\n${'// padding\n'.repeat(200_000)}` }, /larger than 2 MB/],
    ['a syntax error', { 'a.rs': 'fn broken( { let nonce = ;;; }' }, /syntax errors/],
    ['code nested too deeply', { 'deep.ts': `// nonceAdvance\nexport const x = ${'('.repeat(20_000)}1${')'.repeat(20_000)};` }, /nested too deeply|parser or analysis failure|syntax errors/],
  ] as const) {
    it(`is 2 for ${name} without findings, in every format`, (t) => {
      const cwd = tree(t, files);
      for (const format of ['text', 'json', 'sarif']) {
        const { status, stdout, stderr } = run(['.', '--format', format], cwd);
        assert.equal(status, 2, `${format}: ${stdout.slice(0, 500)}`);
        assert.match(stderr, /not every file was analysed in full/);
        assert.match(stdout + stderr, message);
      }
      assert.doesNotMatch(run(['.'], cwd).stdout, /PASS/);
      assert.match(run(['.'], cwd).stdout, /INCOMPLETE: nothing at or above --fail-on high/);
    });
  }

  it('is 0 with --allow-incomplete, which still reports the gap', (t) => {
    const cwd = tree(t, { 'app.js': MINIFIED });
    const { status, stdout, stderr } = run(['.', '--allow-incomplete', '--format', 'json'], cwd);
    assert.equal(status, 0);
    assert.equal(json(stdout).summary.complete, false);
    assert.match(stderr, /notice: app\.js: .*minified/);
  });

  it('stays 1 when there are findings as well, with or without --allow-incomplete', (t) => {
    const cwd = tree(t, { 'app.js': MINIFIED, 'a.ts': CRITICAL_TS });
    assert.equal(run(['.'], cwd).status, 1);
    assert.equal(run(['.', '--allow-incomplete'], cwd).status, 1);
  });

  it('is 0 again once the file is ignored', (t) => {
    assert.equal(run(['.', '--ignore', 'app.js'], tree(t, { 'app.js': MINIFIED })).status, 0);
  });

  it('is marked in JSON and SARIF, and an empty repository is not a gap', (t) => {
    const partial = tree(t, { 'app.js': MINIFIED });
    const empty = tree(t, { 'README.md': 'nonce' });
    for (const [cwd, complete] of [[partial, false], [empty, true]] as const) {
      assert.equal(json(run(['.', '--format', 'json'], cwd).stdout).summary.complete, complete);
      const [{ invocations }] = JSON.parse(run(['.', '--format', 'sarif'], cwd).stdout).runs;
      assert.equal(invocations[0].executionSuccessful, complete);
      assert.equal(invocations[0].toolExecutionNotifications.length, 1);
    }
    assert.equal(run(['.'], empty).status, 0);
  });
});

describe('options in combination', () => {
  const severities = ['info', 'high', 'critical'] as const;
  const rank = (severity: string): number => severities.indexOf(severity.toLowerCase() as 'info');

  it('agree on the exit code, the findings shown and the machine-readable output', async (t) => {
    const cwd = tree(t, { 'a.ts': INFO_TS, 'lib/b.ts': HIGH_TS, 'lib/c.ts': CRITICAL_TS });
    const all = ['INFO', 'HIGH', 'CRITICAL'];
    const check = async (ignore: string | undefined, left: string[], severity: string | undefined, failOn: string | undefined): Promise<void> => {
      const options = Object.entries({ '--ignore': ignore, '--severity': severity, '--fail-on': failOn }).flatMap(([name, value]) => (value ? [name, value] : []));
      const threshold = failOn ?? (severity === 'critical' ? 'critical' : 'high');
      const status = Number(left.some((found) => rank(found) >= rank(threshold)));
      const shown = left.filter((found) => rank(found) >= rank(severity ?? 'info')).length;
      const [text, asJson, asSarif] = await Promise.all(['text', 'json', 'sarif'].map((format) => start(['.', '--format', format, ...options], cwd)));
      const label = options.join(' ');
      assert.deepEqual([text!.status, asJson!.status, asSarif!.status], [status, status, status], label);
      assert.match(text!.stdout, status ? /^FAIL:/m : /^PASS:/m, label);
      const { findings, summary } = json(asJson!.stdout);
      assert.deepEqual([findings.length, summary.failed, summary.complete], [shown, status === 1, true], label);
      assert.equal(JSON.parse(asSarif!.stdout).runs[0].results.length, shown, label);
    };
    for (const [ignore, left] of [[undefined, all], ['lib/c.ts', ['INFO', 'HIGH']], ['lib', ['INFO']], ['*.ts', []]] as const) {
      for (const severity of [undefined, ...severities]) {
        await Promise.all([undefined, 'high', 'critical'].map((failOn) => check(ignore, [...left], severity, failOn)));
      }
    }
  });

  for (const [name, args] of [['an empty path', ['']], ['an empty --ignore', ['.', '--ignore', '']], ['--ignore ./', ['.', '--ignore', './']]] as const) {
    it(`rejects ${name} instead of guessing`, (t) => {
      const { status, stdout, stderr } = run([...args], tree(t, { 'a.ts': CRITICAL_TS }));
      assert.equal(status, 2);
      assert.equal(stdout, '');
      assert.match(stderr, /--help for usage/);
    });
  }

  it('does not depend on the order in which files were created, and names no absolute path', (t) => {
    const files: [string, string][] = [['b/é😀.ts', CRITICAL_TS], ['a.rs', CRITICAL_RS], ['a/x y.ts', HIGH_TS], ['Z.ts', INFO_TS]];
    const [first, second] = [tree(t, Object.fromEntries(files)), tree(t, Object.fromEntries(files.toReversed()))];
    for (const format of ['text', 'json', 'sarif']) {
      // The text report ends with how long it took.
      const report = (cwd: string): string => run(['.', '--format', format], cwd).stdout.replace(/[\d.]+s$/m, '');
      assert.equal(report(first), report(second));
      assert.equal(report(first).includes(first), false);
    }
  });
});

describe('platform', () => {
  it('starts on the Node versions that lack enableCompileCache', (t) => {
    const without = `import module, { syncBuiltinESMExports } from 'node:module'; delete module.enableCompileCache; syncBuiltinESMExports();`;
    const { status, stderr } = run(['.'], tree(t, { 'a.ts': INFO_TS }), ['--import', `data:text/javascript,${encodeURIComponent(without)}`]);
    assert.equal(status, 0, stderr);
  });

  it('exits 2 and not 1 when the report cannot be written', { skip: !existsSync('/dev/full') && 'needs /dev/full' }, (t) => {
    const full = openSync('/dev/full', 'w');
    const { status, stderr } = spawnSync(process.execPath, [CLI, '.', '--format', 'json'], {
      cwd: tree(t, { 'a.ts': INFO_TS }), encoding: 'utf8', stdio: ['ignore', full, 'pipe'],
    });
    closeSync(full);
    assert.equal(status, 2);
    assert.match(stderr, /cannot write the report/);
  });
});

describe('discovery', () => {
  const found = (cwd: string, ...options: string[]): string[] =>
    json(run(['.', '--format', 'json', ...options], cwd).stdout).findings.map(({ severity, file, line, column }) => `${severity} ${file}:${line}:${column}`);

  it('enters directories named like members of Object.prototype', (t) => {
    const names = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];
    assert.equal(found(tree(t, Object.fromEntries(names.map((name) => [`${name}/a.ts`, CRITICAL_TS])))).length, names.length);
  });

  it('reads UTF-16 in either byte order, and does not count a byte order mark as a column', (t) => {
    const cwd = tree(t, { 'utf8.ts': CRITICAL_TS });
    const little = Buffer.from(`\uFEFF${CRITICAL_TS}`, 'utf16le');
    writeFileSync(join(cwd, 'le.ts'), little);
    writeFileSync(join(cwd, 'be.ts'), Buffer.from(little).swap16());
    const oneLine = CRITICAL_TS.replace('\n', ' ');
    writeFileSync(join(cwd, 'line.ts'), oneLine);
    writeFileSync(join(cwd, 'marked.ts'), `\uFEFF${oneLine}`);
    const positions = new Map(found(cwd).map((finding) => finding.split(/ |(?<=\.ts):/).slice(1) as [string, string]));
    assert.equal(positions.size, 5);
    assert.equal(positions.get('le.ts'), positions.get('utf8.ts'));
    assert.equal(positions.get('be.ts'), positions.get('utf8.ts'));
    assert.equal(positions.get('marked.ts'), positions.get('line.ts'));
  });

  it('says which links lead out of the audited directory, and stops at loops', { skip: process.platform === 'win32' && 'links need privileges' }, (t) => {
    const root = tree(t, { 'repo/src/a.ts': INFO_TS, 'shared/b.ts': CRITICAL_TS });
    const repo = join(root, 'repo');
    symlinkSync('../shared', join(repo, 'shared'));
    symlinkSync('src', join(repo, 'inside'));
    symlinkSync('.', join(repo, 'loop'));
    symlinkSync('nowhere', join(repo, 'broken.ts'));
    const { status, stdout } = run(['.', '--format', 'json'], repo);
    assert.equal(status, 2);
    assert.deepEqual(json(stdout).notices, [{ file: 'shared', message: 'not followed: symbolic link out of the audited directory' }]);
    assert.equal(run(['.', '--ignore', 'shared'], repo).status, 0);
  });

  it('takes types in a .js file for what they are, not for syntax errors', (t) => {
    const code = `// @flow\nimport { NonceAccount } from '@solana/web3.js';\ntype T = { nonce: string };\nexport function f(nonce: string): T { return { nonce }; }\n`;
    assert.deepEqual(json(run(['.', '--format', 'json'], tree(t, { 'a.js': code })).stdout).notices, []);
  });

  it('does not backtrack over long runs of blank lines or exports', (t) => {
    const cwd = tree(t, { 'blank.ts': `export const a = 1;${'\n'.repeat(200_000)}`, 'star.ts': 'export *\n'.repeat(50_000) });
    const start = performance.now();
    run(['.'], cwd);
    assert.ok(performance.now() - start < 15_000);
  });

  it('keeps escape sequences in file names out of the terminal', { skip: process.platform === 'win32' && 'not a valid name there' }, (t) => {
    const { stdout, stderr } = run(['.', '--format', 'json'], tree(t, { '\u001b[2Jx.js': MINIFIED }));
    assert.equal(stderr.includes('\u001b'), false);
    assert.equal(json(stdout).notices.length, 1);
  });
});

describe('GitHub line hashes', () => {
  // From src/fingerprints.test.ts of github/codeql-action.
  const LINES = ['e9496ae3ebfced30:1', 'fb7c023a8b9ccb3f:1', 'ce8ba1a563dcdaca:1', 'e20e36e16fcb0cc8:1', 'b3edc88f2938467e:1', 'c8e28b0b4002a3a0:1', 'c129715d7a2bc9a3:1'];
  for (const [name, text, hashes] of [
    ['an empty file', '', ['c129715d7a2bc9a3:1']],
    ['short lines', ' a\nb\n  \t\tc\n d', ['271789c17abda88f:1', '54703d4cd895b18:1', '180aee12dab6264:1', 'a23a3dc5e078b07b:1']],
    ['LF', ' hello; \t\nworld!!!\n\n\n  \t\tGreetings\n End\n', LINES],
    ['CR', ' hello; \t\nworld!!!\r\r\r  \t\tGreetings\r End\r', LINES],
    ['CRLF', ' hello; \t\r\nworld!!!\r\n\r\n\r\n  \t\tGreetings\r\n End\r\n', LINES],
    ['mixed line ends', ' hello; \t\nworld!!!\r\n\n\r  \t\tGreetings\r End\r\n', LINES],
    ['repeated lines', 'Lorem ipsum dolor sit amet.\n'.repeat(10), [
      'a7f2ff13bc495cf2:1', 'a7f2ff13bc495cf2:2', 'a7f2ff13bc495cf2:3', 'a7f2ff13bc495cf2:4', 'a7f2ff13bc495cf2:5', 'a7f2ff13bc495cf2:6',
      'a7f2ff1481e87703:1', 'a9cf91f7bbf1862b:1', '55ec222b86bcae53:1', 'cc97dc7b1d7d8f7b:1', 'c129715d7a2bc9a3:1',
    ]],
  ] as const) {
    it(`match for ${name}`, () => assert.deepEqual(lineHashes(text), hashes));
  }

  it('are the fingerprints in the report', () => {
    const [{ results }] = JSON.parse(run(['affected', '--format', 'sarif'], FIXTURES).stdout).runs;
    assert.ok(results.length > 0);
    for (const { partialFingerprints, locations: [{ physicalLocation: { artifactLocation, region } }] } of results) {
      const hashes = lineHashes(readFileSync(join(FIXTURES, decodeURIComponent(artifactLocation.uri)), 'utf8'));
      assert.equal(partialFingerprints.primaryLocationLineHash, hashes[region.startLine - 1]);
    }
  });
});

/** Findings as `C:3 H:5`, by the initial of the severity and the line. */
const CASES: [name: string, file: 'a.ts' | 'a.rs', code: string, expected: string][] = [
  // An instruction that is only sometimes added in front does not make the transaction safe.
  ['conditional add in front', 'a.ts', `${WEB3}export function f(k, cu, hash) {
 const tx = new Transaction({ recentBlockhash: hash, feePayer: k });
 if (cu) tx.add(cu);
 tx.add(SystemProgram.nonceAdvance(k));
 return tx;
}`, 'H:5'],
  ['early return after an add', 'a.ts', `${WEB3}export function f(k, cu, hash) {
 const tx = new Transaction({ recentBlockhash: hash, feePayer: k });
 if (cu) { tx.add(cu); return tx; }
 tx.add(SystemProgram.nonceAdvance(k));
 return tx;
}`, 'H:5'],
  ['an add in every branch', 'a.ts', `${WEB3}export function f(k, cu, a, b, hash) {
 const tx = new Transaction({ recentBlockhash: hash, feePayer: k });
 if (cu) tx.add(a); else tx.add(b);
 tx.add(SystemProgram.nonceAdvance(k));
 return tx;
}`, 'I:5'],
  ['an add earlier in the same branch', 'a.ts', `${WEB3}export function f(k, cu, hash) {
 const tx = new Transaction({ recentBlockhash: hash, feePayer: k });
 if (cu) { tx.add(cu); tx.add(SystemProgram.nonceAdvance(k)); }
 return tx;
}`, 'I:4'],
  ['conditional unshift', 'a.ts', `${WEB3}export function f(k, cu, n: NonceAccount) {
 const ixs = [SystemProgram.nonceAdvance(k)];
 if (cu) ixs.unshift(cu);
 return new TransactionMessage({ payerKey: k, recentBlockhash: n.nonce, instructions: ixs });
}`, 'C:3 C:5'],
  ['conditional push in front', 'a.ts', `${WEB3}export function f(k, cu, n: NonceAccount) {
 const ixs = [];
 if (cu) ixs.push(cu);
 ixs.push(SystemProgram.nonceAdvance(k));
 return new TransactionMessage({ payerKey: k, recentBlockhash: n.nonce, instructions: ixs });
}`, 'C:5 C:6'],
  ['spread that can be empty', 'a.ts', `${WEB3}export const f = (k, cu, n: NonceAccount) => new TransactionMessage({ payerKey: k, recentBlockhash: n.nonce,
 instructions: [...(cu ? [cu] : []), SystemProgram.nonceAdvance(k)] });`, 'C:2 C:3'],
  ['unshift through an alias', 'a.ts', `${WEB3}export function f(k, cb, n: NonceAccount) {
 const ixs = [SystemProgram.nonceAdvance(k)];
 const list = ixs;
 list.unshift(cb);
 return new TransactionMessage({ payerKey: k, recentBlockhash: n.nonce, instructions: ixs });
}`, 'I:3 C:6'],
  ['unshift on tx.instructions', 'a.ts', `${WEB3}export function f(tx: Transaction, k, n: NonceAccount) {
 tx.instructions.unshift(SystemProgram.nonceAdvance(k));
 tx.recentBlockhash = n.nonce;
}`, 'C:3 C:4'],
  ['Rust: conditional push in front', 'a.rs', `${SDK}fn f(cu: Option<Instruction>, k: &Pubkey, h: &Hash) {
 let mut ixs = vec![];
 if let Some(cu) = cu { ixs.push(cu); }
 ixs.push(system_instruction::advance_nonce_account(k, k));
 Message::new_with_blockhash(&ixs, None, h);
}`, 'H:5'],
  ['Rust: conditional insert at 0', 'a.rs', `${SDK}fn f(cu: Option<Instruction>, k: &Pubkey, d: &Data) {
 let mut ixs = vec![system_instruction::advance_nonce_account(k, k)];
 if let Some(cu) = cu { ixs.insert(0, cu); }
 Message::new_with_blockhash(&ixs, None, &d.blockhash());
}`, 'I:2 C:3 C:5'],
  ['Rust: insert at 0 through an alias', 'a.rs', `${SDK}fn f(d: &Data, k: &Pubkey, cb: Instruction) {
 let mut ixs = vec![system_instruction::advance_nonce_account(k, k)];
 let list = &mut ixs;
 list.insert(0, cb);
 Message::new_with_blockhash(&ixs, None, &d.blockhash());
}`, 'I:2 I:3 C:6'],

  // A replacement program next to a System nonce does not hide it.
  ['stored nonce passed to a function that consumes', 'a.ts', `${CONSUME}${WEB3}function relay(nonce: string, k) {
 const c = getConsumeNonceInstruction({ nonceAccount: k });
 return new TransactionMessage({ payerKey: k, recentBlockhash: nonce, instructions: [c] });
}
export async function go(connection: Connection, k) {
 const account = await connection.getNonce(k);
 return relay(account.nonce, k);
}`, 'H:8 C:9'],
  ['consume and System advance in one function', 'a.ts', `${CONSUME}${WEB3}export function relay({ nonce, k }) {
 const c = getConsumeNonceInstruction({ nonceAccount: k });
 return new Transaction({ recentBlockhash: nonce, feePayer: k }).add(SystemProgram.nonceAdvance(k)).add(c);
}`, 'C:5'],
  ['a replacement nonce alone', 'a.ts', `${CONSUME}${WEB3}export function relay(nonce: string, k) {
 const c = getConsumeNonceInstruction({ nonceAccount: k });
 return new TransactionMessage({ payerKey: k, recentBlockhash: nonce, instructions: [c] });
}`, ''],

  // Ways to write a call.
  ['bracket call on SystemProgram', 'a.ts', `${WEB3}export const f = (k) => SystemProgram['nonceWithdraw'](k);`, 'I:2'],
  ['bracket call on a connection', 'a.ts', `${WEB3}export async function f(connection: Connection, k) {
 const { nonce } = (await connection['getNonce'](k))!;
 return { recentBlockhash: nonce };
}`, 'H:3 C:4'],
  ['Object.assign', 'a.ts', `${WEB3}export const f = (tx: Transaction, nonceInfo) => Object.assign(tx, { nonceInfo });`, 'C:2'],
  ['subclass of Transaction', 'a.ts', `${WEB3}class T extends Transaction {}\nexport const f = (nonceInfo) => new T({ nonceInfo });`, 'C:3'],
  ['Rust: Data::new', 'a.rs', `use solana_message::Message;\nuse solana_nonce::state::Data;\nfn f(k: Pubkey, n: DurableNonce) { let d = Data::new(k, n, 5000);\n Message::new_with_blockhash(&[], None, &d.blockhash()); }`, 'I:3 C:4'],
];

describe('analysis', () => {
  for (const [name, file, code, expected] of CASES) {
    it(name, (t) => {
      const { findings, notices } = json(run(['.', '--format', 'json'], tree(t, { [file]: code })).stdout);
      assert.deepEqual(notices, []);
      assert.deepEqual(findings.map(({ severity, line }) => `${severity[0]}:${line}`).sort(), expected.split(' ').filter(Boolean).sort());
    });
  }

  for (const [file, code] of [
    ['a.ts', `${WEB3}export async function f(connection: Connection, n: NonceAccount, k) {\n const { blockhash } = await connection.getLatestBlockhash();\n const list: any[] = [];\n${' list.push({ hash: blockhash });\n'.repeat(250)} list.push({ hash: n.nonce });\n return new TransactionMessage({ payerKey: k, recentBlockhash: list[k].hash, instructions: [] });\n}`],
    ['a.rs', `${SDK}struct E { h: Hash }\nfn f(d: &Data, c: &RpcClient, i: usize) {\n let b = c.get_latest_blockhash().unwrap();\n let mut list = vec![];\n${' list.push(E { h: b });\n'.repeat(250)} list.push(E { h: d.blockhash() });\n Message::new_with_blockhash(&[], None, &list[i].h);\n}`],
  ] as const) {
    it(`discloses that it gave up on some of the values a variable can have (${file})`, (t) => {
      const { findings, notices } = json(run(['.', '--format', 'json'], tree(t, { [file]: code })).stdout);
      assert.ok(findings.some(({ severity }) => severity === 'CRITICAL') || notices.some(({ message }) => /budget exhausted/.test(message)));
    });
  }
});
