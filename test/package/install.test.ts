import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Finding } from '../../src/types.ts';
import { CRITICAL_RS, CRITICAL_TS } from '../helpers.ts';

/** npm sets variables for the scripts it runs, which would otherwise configure the npm that runs in here. */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(npm_|NODE_TEST)/i.test(name)));
const isWindows = process.platform === 'win32';
const npm = (args: string[], cwd: string): string => execFileSync('npm', args, { cwd, env, encoding: 'utf8', shell: isWindows, stdio: ['ignore', 'pipe', 'inherit'] });

const source = resolve('.');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'simd0723-package-')));
after(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, 'project');
mkdirSync(project);
writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', private: true }));

interface Packed {
  filename: string;
  files: { path: string }[];
}
const report = npm(['pack', '--json', '--pack-destination', root], source);
const [packed] = JSON.parse(report.slice(report.search(/^\[/m))) as [Packed];
npm(['install', '--no-audit', '--no-fund', join(root, packed.filename)], project);
const installed = join(project, 'node_modules', 'simd0723-audit');
const cli = join(installed, 'dist', 'cli.js');

describe('the packed tarball', () => {
  it('holds the build, the grammar, their licenses and the documentation, and nothing else', () => {
    const modules = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
    const expected = [
      'LICENSE',
      'README.md',
      'package.json',
      ...['LICENSE-tree-sitter-rust', 'README.md', 'tree-sitter-rust.wasm'].map((file) => `grammars/${file}`),
      ...modules.map((file) => `dist/${file.replaceAll('\\', '/').replace(/\.ts$/, '.js')}`),
    ];
    const files = packed.files.map(({ path }) => path);
    assert.deepEqual(files.sort(), expected.sort());
  });

  it('names no path of the machine it was built on', () => {
    for (const { path } of packed.files.filter(({ path }) => !path.endsWith('.wasm'))) {
      const text = readFileSync(join(installed, path), 'utf8');
      assert.equal(text.includes(source), false, path);
      assert.doesNotMatch(text, /\/(Users|home)\/\w|[A-Z]:\\Users\\/, path);
    }
  });
});

describe('the installed package', () => {
  it('brings no development dependency', () => {
    const { devDependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as { devDependencies: Record<string, string> };
    for (const name of Object.keys(devDependencies)) assert.equal(existsSync(join(project, 'node_modules', name)), false, name);
  });

  it('puts a command on the path that audits TypeScript and, with the packed grammar, Rust', () => {
    const bin = join(project, 'node_modules', '.bin', isWindows ? 'simd0723-audit.cmd' : 'simd0723-audit');
    if (!isWindows) assert.ok(statSync(bin).mode & 0o111);
    const code = join(project, 'code');
    mkdirSync(code);
    writeFileSync(join(code, 'a.rs'), CRITICAL_RS);
    writeFileSync(join(code, 'a.ts'), CRITICAL_TS);
    const { status, stdout, stderr } = spawnSync(bin, ['.', '--format', 'json'], { cwd: code, env, encoding: 'utf8', shell: isWindows });
    assert.equal(status, 1, stderr);
    const { findings, notices } = JSON.parse(stdout) as { findings: Finding[]; notices: unknown[] };
    assert.deepEqual(notices, []);
    assert.deepEqual(findings.map(({ severity, file, line }) => `${severity} ${file}:${line}`), ['CRITICAL a.rs:2', 'CRITICAL a.ts:2']);
  });

  it('reports the version in its package.json', () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    assert.equal(spawnSync(process.execPath, [cli, '--version'], { cwd: project, env, encoding: 'utf8' }).stdout.trim(), version);
  });

  for (const suite of ['cli', 'wave1', 'wave2']) {
    it(`passes the ${suite} suite`, () => {
      const { status, stdout } = spawnSync(process.execPath, ['--test', `test/${suite}.test.ts`], { env: { ...env, SIMD0723_CLI: cli }, encoding: 'utf8' });
      assert.equal(status, 0, stdout.slice(-4000));
      assert.match(stdout, /^# pass [1-9]|^ℹ pass [1-9]/m);
    });
  }
});
