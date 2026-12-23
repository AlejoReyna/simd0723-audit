import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { audit } from '../src/audit.ts';
import { renderSarif } from '../src/report/sarif.ts';
import type { Report } from '../src/types.ts';
import { CRITICAL_TS, FIXTURES, tree } from './helpers.ts';

const schema = JSON.parse(readFileSync(new URL('./schema/sarif-2.1.0.json', import.meta.url), 'utf8'));
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats.default(ajv);
const validate = ajv.compile(schema);

/** Renders a report and checks it against the SARIF 2.1.0 schema. */
function sarif(report: Report) {
  const log = JSON.parse(renderSarif(report, { version: '1.2.3', failOn: 'HIGH', failed: true }));
  const valid: boolean = validate(log);
  assert.ok(valid, ajv.errorsText(validate.errors, { separator: '\n' }));
  return log.runs[0];
}

const EMPTY: Report = { findings: [], notices: [], filesScanned: 0, filesAnalyzed: 0 };

describe('SARIF 2.1.0', () => {
  it('is valid for the affected fixtures', async () => {
    const report = await audit('affected', { cwd: FIXTURES });
    const run = sarif(report);
    assert.equal(run.results.length, report.findings.length);
    assert.deepEqual(new Set(run.results.map(({ level }: { level: string }) => level)), new Set(['error', 'warning', 'note']));

    for (const [index, result] of run.results.entries()) {
      const finding = report.findings[index]!;
      assert.equal(run.tool.driver.rules[result.ruleIndex].id, finding.ruleId);
      assert.equal(result.level, { CRITICAL: 'error', HIGH: 'warning', INFO: 'note' }[finding.severity]);
      assert.ok(result.message.text.includes(finding.why) && result.message.text.includes(finding.remediation));

      const { artifactLocation, region } = result.locations[0].physicalLocation;
      const line = readFileSync(join(FIXTURES, artifactLocation.uri), 'utf8').split('\n')[region.startLine - 1]!;
      assert.ok(region.startColumn >= 1 && region.endColumn <= line.length + 1, `${artifactLocation.uri}:${region.startLine} is inside the line`);
      assert.ok(line.slice(region.startColumn - 1).trim().length > 0);
    }
  });

  it('is valid without findings, and still lists the rules', () => {
    const run = sarif(EMPTY);
    assert.deepEqual(run.results, []);
    assert.deepEqual(
      run.tool.driver.rules.map(({ id }: { id: string }) => id),
      ['dnt-lifetime-usage', 'dnt-rpc-or-offline-flow', 'nonce-account-management'],
    );
  });

  it('links to the repository that package.json names', () => {
    const { homepage, repository } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const { informationUri } = sarif(EMPTY).tool.driver;
    assert.equal(homepage, `${informationUri}#readme`);
    assert.equal(repository.url, `git+${informationUri}.git`);
  });

  it('scores CRITICAL over 9.0 and HIGH from 7.0 to 8.9, as GitHub ranks them', () => {
    const scores = sarif(EMPTY).tool.driver.rules.map((rule: { properties: Record<string, string> }) => rule.properties['security-severity']);
    assert.deepEqual(scores, ['9.5', '8.0', undefined]);
  });

  it('reports files that were not analysed', () => {
    const run = sarif({ ...EMPTY, notices: [{ file: 'src/big file.js', message: 'too big' }] });
    const [notification] = run.invocations[0].toolExecutionNotifications;
    assert.equal(notification.message.text, 'too big');
    assert.equal(notification.locations[0].physicalLocation.artifactLocation.uri, 'src/big%20file.js');
  });

  it('encodes paths as URIs', async (t) => {
    const root = tree(t, { 'app/[id]/a b#1.ts': CRITICAL_TS });
    const [result] = sarif(await audit('.', { cwd: root })).results;
    const { uri } = result.locations[0].physicalLocation.artifactLocation;
    assert.equal(uri, 'app/%5Bid%5D/a%20b%231.ts');
    assert.equal(decodeURIComponent(uri), 'app/[id]/a b#1.ts');
  });

  it('gives each finding a fingerprint that survives moving the line', async (t) => {
    const [first, second] = [tree(t, { 'a.ts': CRITICAL_TS + CRITICAL_TS }), tree(t, { 'a.ts': `// moved\n\n${CRITICAL_TS}${CRITICAL_TS}` })];
    const fingerprints = async (cwd: string): Promise<string[]> =>
      sarif(await audit('.', { cwd })).results.map((result: { partialFingerprints: object }) => JSON.stringify(result.partialFingerprints));
    const before = await fingerprints(first);
    assert.equal(before.length, 2);
    assert.equal(new Set(before).size, 2, 'identical lines get different fingerprints');
    assert.deepEqual(await fingerprints(second), before);
  });
});
