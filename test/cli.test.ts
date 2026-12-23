import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { Finding } from '../src/types.ts';
import { CRITICAL_RS, CRITICAL_TS, FIXTURES, HIGH_TS, INFO_TS, tree } from './helpers.ts';

/** `SIMD0723_CLI=dist/cli.js npm test` checks the build instead of the sources. */
const CLI = resolve(process.env['SIMD0723_CLI'] ?? 'src/cli.ts');

function run(args: string[], cwd = FIXTURES) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  return { status, stdout, stderr };
}

const findingsIn = (stdout: string): Finding[] => JSON.parse(stdout).findings;

describe('exit code', () => {
  it('is 1 on the affected fixtures and 0 on the unaffected ones', () => {
    assert.equal(run(['affected']).status, 1);
    assert.equal(run(['unaffected']).status, 0);
  });

  it('is 0 when only INFO is found', (t) => {
    const { status, stdout } = run(['.'], tree(t, { 'a.ts': INFO_TS }));
    assert.equal(status, 0);
    assert.match(stdout, /PASS/);
  });

  it('follows --fail-on', (t) => {
    const high = tree(t, { 'a.ts': HIGH_TS });
    assert.equal(run(['.'], high).status, 1);
    assert.equal(run(['.', '--fail-on', 'high'], high).status, 1);
    assert.equal(run(['.', '--fail-on', 'critical'], high).status, 0);
    assert.equal(run(['.', '--fail-on', 'critical'], tree(t, { 'a.rs': CRITICAL_RS })).status, 1);
  });

  it('counts findings that --severity hides, and says so', (t) => {
    const root = tree(t, { 'a.ts': HIGH_TS });
    const { status, stdout } = run(['.', '--severity', 'critical', '--fail-on', 'high'], root);
    assert.equal(status, 1);
    assert.match(stdout, /1 more below --severity not shown/);
    assert.match(stdout, /FAIL: findings at or above --fail-on high/);
  });

  it('defaults to --fail-on critical with --severity critical', (t) => {
    assert.equal(run(['.', '--severity', 'critical'], tree(t, { 'a.ts': HIGH_TS })).status, 0);
  });

  it('is 0 for a repository without any source files', (t) => {
    assert.equal(run(['.'], tree(t, { 'README.md': 'nonce' })).status, 0);
  });

  for (const [name, args, message] of [
    ['no path', [], /missing <path>/],
    ['a path that does not exist', ['nowhere'], /no such file or directory: nowhere/],
    ['two paths', ['affected', 'unaffected'], /expected one <path>, got 2/],
    ['an unknown option', ['affected', '--formt', 'json'], /--formt/],
    ['an unknown format', ['affected', '--format', 'xml'], /--format must be one of text, json, sarif; got "xml"/],
    ['an unknown severity', ['affected', '--severity', 'low'], /--severity must be one of info, high, critical/],
    ['--fail-on info', ['affected', '--fail-on', 'info'], /--fail-on must be one of high, critical/],
  ] as const) {
    it(`is 2 for ${name}, with nothing on stdout`, () => {
      const { status, stdout, stderr } = run([...args]);
      assert.equal(status, 2);
      assert.equal(stdout, '');
      assert.match(stderr, message);
      assert.doesNotMatch(stderr, /\n\s+at /, 'no stack trace');
    });
  }
});

describe('options', () => {
  it('--severity sets the lowest severity reported', () => {
    for (const [severity, expected] of [
      ['info', ['CRITICAL', 'HIGH', 'INFO']],
      ['high', ['CRITICAL', 'HIGH']],
      ['critical', ['CRITICAL']],
    ] as const) {
      const findings = findingsIn(run(['affected', '--format', 'json', '--severity', severity]).stdout);
      assert.deepEqual([...new Set(findings.map((finding) => finding.severity))], expected);
    }
  });

  it('--ignore takes globs relative to the audited directory or to the working directory, and repeats', (t) => {
    const root = tree(t, { 'pkg/src/a.ts': CRITICAL_TS, 'pkg/test/b.ts': CRITICAL_TS, 'pkg/legacy/deep/c.rs': CRITICAL_RS });
    const files = (...ignore: string[]) =>
      findingsIn(run(['pkg', '--format', 'json', ...ignore.flatMap((glob) => ['--ignore', glob])], root).stdout).map(({ file }) => file);
    assert.deepEqual(files(), ['pkg/legacy/deep/c.rs', 'pkg/src/a.ts', 'pkg/test/b.ts']);
    assert.deepEqual(files('test/**'), ['pkg/legacy/deep/c.rs', 'pkg/src/a.ts']);
    assert.deepEqual(files('pkg/test/**', '**/*.rs'), ['pkg/src/a.ts']);
    assert.deepEqual(files('legacy', './test/'), ['pkg/src/a.ts']);
    assert.deepEqual(files('b.ts'), ['pkg/legacy/deep/c.rs', 'pkg/src/a.ts']);
  });

  it('--help and --version exit 0', () => {
    const help = run(['--help']);
    assert.equal(help.status, 0);
    for (const option of ['--format', '--severity', '--fail-on', '--ignore']) assert.ok(help.stdout.includes(option));
    assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+\n$/);
  });
});

describe('paths', () => {
  it('are relative to the working directory, or to the target if it is elsewhere', (t) => {
    const root = tree(t, { 'repo/src/a.ts': CRITICAL_TS });
    mkdirSync(join(root, 'elsewhere'));
    const file = (args: string[], cwd: string) => findingsIn(run([...args, '--format', 'json'], cwd).stdout)[0]?.file;
    assert.equal(file(['repo'], root), 'repo/src/a.ts');
    assert.equal(file(['.'], join(root, 'repo')), 'src/a.ts');
    assert.equal(file([join(root, 'repo')], join(root, 'elsewhere')), 'src/a.ts');
    assert.equal(file(['../repo/src/a.ts'], join(root, 'elsewhere')), 'a.ts');
  });
});

describe('output', () => {
  it('json has every required field on every finding', () => {
    const report = JSON.parse(run(['affected', '--format', 'json']).stdout);
    assert.ok(report.findings.length > 50);
    for (const finding of report.findings) {
      for (const field of ['ruleId', 'severity', 'file', 'snippet', 'why', 'remediation']) {
        assert.equal(typeof finding[field], 'string', field);
        assert.notEqual(finding[field], '', field);
      }
      assert.ok(finding.line >= 1 && finding.column >= 1 && finding.endColumn > finding.column);
    }
    const count = (severity: string) => report.findings.filter((finding: Finding) => finding.severity === severity).length;
    assert.deepEqual(
      [report.summary.critical, report.summary.high, report.summary.info, report.summary.failed],
      [count('CRITICAL'), count('HIGH'), count('INFO'), true],
    );
  });

  it('text shows location, snippet, why and fix, and has no colour codes when piped', () => {
    const { stdout } = run(['affected/web3js/src/versioned.ts']);
    assert.match(stdout, /^CRITICAL {2}dnt-lifetime-usage/);
    assert.match(stdout, /affected\/web3js\/src\/versioned\.ts:22:5\n {4}recentBlockhash: nonceAccount\.nonce/);
    assert.match(stdout, /why {2}A durable nonce value is used as the blockhash/);
    assert.match(stdout, /fix {2}If signing and sending fit/);
    assert.match(stdout, /^CRITICAL {2}dnt-lifetime-usage +2 +1 {2}fails with BlockhashNotFound$/m);
    assert.doesNotMatch(stdout, /\x1b/);
  });

  it('survives a reader that closes the pipe early', () => {
    const { stdout, stderr } = spawnSync('sh', ['-c', `"${process.execPath}" "${CLI}" affected --format json | head -c 1`], {
      cwd: FIXTURES,
      encoding: 'utf8',
    });
    assert.equal(stdout, '{');
    assert.equal(stderr, '');
  });
});
