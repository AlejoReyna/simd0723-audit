import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RULES, advice, severityOf } from '../src/rules.ts';
import type { Advice } from '../src/types.ts';

const everyAdvice: Advice[] = Object.values(advice).map((entry) => (typeof entry === 'function' ? entry('api') : entry));

describe('rules', () => {
  it('are one per severity', () => {
    assert.deepEqual(
      RULES.map(({ id, severity }) => `${severity} ${id}`),
      ['CRITICAL dnt-lifetime-usage', 'HIGH dnt-rpc-or-offline-flow', 'INFO nonce-account-management'],
    );
  });

  it('say why in one sentence that names SIMD-0723', () => {
    for (const { why } of everyAdvice) {
      assert.match(why, /SIMD-0723/);
      assert.equal(why.split(/[.!?](?:\s|$)/).filter(Boolean).length, 1, why);
    }
  });

  it('point CRITICAL and HIGH to onchain signature verification, with its expiry and revocation caveat', () => {
    for (const { ruleId, remediation } of everyAdvice) {
      if (severityOf(ruleId) === 'INFO') continue;
      for (const text of ['PDA', 'verifies it onchain', 'ed25519-programmatic-signer', 'blueshift-gg/vector', 'expiry', 'a failed transaction does not revoke it']) {
        assert.ok(remediation.includes(text), `"${text}" is missing from: ${remediation}`);
      }
    }
  });

  it('tell INFO to keep using a recent blockhash, and nothing about migrating', () => {
    for (const { ruleId, remediation } of everyAdvice) {
      if (severityOf(ruleId) !== 'INFO') continue;
      assert.match(remediation, /recent blockhash/);
      assert.doesNotMatch(remediation, /PDA/);
    }
  });
});
