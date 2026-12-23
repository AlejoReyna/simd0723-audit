import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { audit } from '../src/audit.ts';
import { FIXTURES } from './helpers.ts';

/** `//~ CRITICAL some text`: a finding of that severity on this line, whose `why` contains the text. */
const EXPECTATION = /\/\/~ (CRITICAL|HIGH|INFO) ?((?:(?!\/\/~).)*)/g;

interface Expected {
  at: string;
  why: string;
}

function expectationsIn(project: string): Expected[] {
  return readdirSync(project, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .flatMap((entry) => {
      const path = join(entry.parentPath, entry.name);
      const file = path.slice(project.length + 1).split(sep).join('/');
      return readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          [...line.matchAll(EXPECTATION)].map(([, severity, why]) => ({ at: `${file}:${index + 1} ${severity}`, why: why!.trim() })),
        );
    });
}

const projects = (kind: string): string[] => readdirSync(join(FIXTURES, kind)).map((name) => join(FIXTURES, kind, name));

describe('affected code', () => {
  for (const project of projects('affected')) {
    it(`reports exactly the annotated lines in ${project.slice(FIXTURES.length)}`, async () => {
      const expected = expectationsIn(project);
      const { findings, notices } = await audit(project, { cwd: project });
      const actual = findings.map((finding) => ({ at: `${finding.file}:${finding.line} ${finding.severity}`, why: finding.why }));

      assert.deepEqual(actual.map(({ at }) => at).sort(), expected.map(({ at }) => at).sort());
      for (const { at, why } of expected) {
        const found = actual.find((finding) => finding.at === at)!;
        assert.ok(found.why.includes(why), `${at}: expected "${why}" in "${found.why}"`);
      }
      assert.deepEqual(notices, []);
    });
  }
});

describe('unaffected code', () => {
  for (const project of projects('unaffected')) {
    it(`reports nothing in ${project.slice(FIXTURES.length)}`, async () => {
      const { findings, notices, filesAnalyzed } = await audit(project, { cwd: project });
      assert.deepEqual(findings.map((finding) => `${finding.file}:${finding.line} ${finding.severity} ${finding.why}`), []);
      assert.deepEqual(notices, []);
      assert.ok(filesAnalyzed > 0, 'the fixtures must mention nonces, or they prove nothing');
    });
  }
});
