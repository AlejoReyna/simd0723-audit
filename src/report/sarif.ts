import { RULES, SPEC_URL } from '../rules.ts';
import { isComplete } from '../types.ts';
import type { Report, Severity } from '../types.ts';
import type { ReportContext } from './json.ts';

const REPOSITORY_URL = 'https://github.com/AlejoReyna/simd0723-audit';

const LEVEL: Record<Severity, 'error' | 'warning' | 'note'> = { CRITICAL: 'error', HIGH: 'warning', INFO: 'note' };

/** GitHub shows a score over 9.0 as Critical and one from 7.0 to 8.9 as High. Without a score it shows the level. */
const SECURITY_SEVERITY: Partial<Record<Severity, string>> = { CRITICAL: '9.5', HIGH: '8.0' };

/** Renders SARIF 2.1.0 within the subset that GitHub code scanning reads. */
export function renderSarif(report: Report, { version }: ReportContext): string {
  return JSON.stringify(
    {
      $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'simd0723-audit',
              version,
              semanticVersion: version,
              informationUri: REPOSITORY_URL,
              rules: RULES.map((rule) => ({
                id: rule.id,
                name: rule.id.replace(/(^|-)(\w)/g, (_, _dash, letter: string) => letter.toUpperCase()),
                shortDescription: { text: rule.title },
                fullDescription: { text: rule.description },
                helpUri: SPEC_URL,
                help: { text: `${rule.description} After SIMD-0723 activates: ${rule.afterActivation}.` },
                defaultConfiguration: { level: LEVEL[rule.severity] },
                properties: {
                  tags: ['solana', 'simd-0723', ...(SECURITY_SEVERITY[rule.severity] ? ['security'] : [])],
                  precision: 'high',
                  ...(SECURITY_SEVERITY[rule.severity] && { 'security-severity': SECURITY_SEVERITY[rule.severity] }),
                },
              })),
            },
          },
          columnKind: 'utf16CodeUnits',
          originalUriBaseIds: { '%SRCROOT%': { description: { text: 'The directory that reported paths are relative to.' } } },
          invocations: [
            {
              executionSuccessful: isComplete(report),
              toolExecutionNotifications: report.notices.map((notice) => ({
                level: 'warning',
                message: { text: notice.message },
                locations: [{ physicalLocation: { artifactLocation: artifactLocation(notice.file) } }],
              })),
            },
          ],
          results: report.findings.map((finding) => ({
            ruleId: finding.ruleId,
            ruleIndex: RULES.findIndex((rule) => rule.id === finding.ruleId),
            level: LEVEL[finding.severity],
            message: { text: `${finding.why}\n\nFix: ${finding.remediation}` },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: artifactLocation(finding.file),
                  region: {
                    startLine: finding.line,
                    startColumn: finding.column,
                    endLine: finding.line,
                    endColumn: finding.endColumn,
                  },
                  contextRegion: { startLine: finding.line, snippet: { text: finding.snippet } },
                },
              },
            ],
            partialFingerprints: { primaryLocationLineHash: finding.fingerprint },
            properties: { severity: finding.severity, why: finding.why, remediation: finding.remediation },
          })),
        },
      ],
    },
    null,
    2,
  );
}

/** Windows allows file names that are not valid Unicode, which cannot be encoded as they are. */
const artifactLocation = (file: string) => ({ uri: file.toWellFormed().split('/').map(encodeURIComponent).join('/'), uriBaseId: '%SRCROOT%' });
