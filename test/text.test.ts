import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderText } from '../src/report/text.ts';
import type { Finding, Report } from '../src/types.ts';

const FINDING: Finding = {
  ruleId: 'dnt-lifetime-usage',
  severity: 'CRITICAL',
  file: 'src/a.ts',
  line: 3,
  column: 5,
  endColumn: 9,
  snippet: 'const tx = build();',
  fingerprint: '1:1',
  why: 'It breaks.',
  remediation: 'Fix it.',
};

function render(finding: Partial<Finding>, options = {}): string {
  const report: Report = { findings: [{ ...FINDING, ...finding }], notices: [], filesScanned: 1, filesAnalyzed: 1 };
  return renderText(report, { version: '0', failOn: 'HIGH', failed: true }, { color: false, width: 60, hidden: 0, seconds: 0.5, ...options });
}

describe('text report', () => {
  it('reads like this', () => {
    assert.equal(
      render({}),
      `CRITICAL  dnt-lifetime-usage  Transaction lifetime depends on a durable nonce

  src/a.ts:3:5
    const tx = build();
    why  It breaks.
    fix  Fix it.

SEVERITY  RULE                      FINDINGS  FILES  AFTER ACTIVATION
CRITICAL  dnt-lifetime-usage               1      1  fails with BlockhashNotFound
HIGH      dnt-rpc-or-offline-flow          0      0  the assumption stops holding
INFO      nonce-account-management         0      0  keeps working with a recent blockhash

1 file scanned, 1 parsed, 0.50s
FAIL: findings at or above --fail-on high`,
    );
  });

  it('wraps prose and shortens source lines to the width of the terminal', () => {
    const lines = render({ why: 'word '.repeat(40).trim(), snippet: 'x'.repeat(200) }).split('\n').filter((line) => /^ {4}/.test(line));
    assert.ok(lines.length > 4);
    for (const line of lines) assert.ok(line.length <= 60, `${line.length}: ${line}`);
  });

  it('adds colour only when asked to', () => {
    assert.match(render({}, { color: true }), /\x1b\[1;31mCRITICAL\x1b\[0m/);
    assert.doesNotMatch(render({}), /\x1b/);
  });

  it('keeps escape sequences in audited code away from the terminal', () => {
    const text = render({ snippet: 'a\x1b[2J\x07\x9b31mb\u202ec', file: 'src/\x1b]0;x\x07.ts' });
    assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/);
  });
});
