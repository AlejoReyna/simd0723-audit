import { SPEC_URL } from '../rules.ts';
import { isComplete } from '../types.ts';
import type { Report, Severity } from '../types.ts';

export interface ReportContext {
  version: string;
  failOn: Severity;
  failed: boolean;
}

export function renderJson(report: Report, { version, failOn, failed }: ReportContext): string {
  const count = (severity: Severity): number => report.findings.filter((finding) => finding.severity === severity).length;
  return JSON.stringify(
    {
      tool: { name: 'simd0723-audit', version },
      spec: SPEC_URL,
      summary: {
        critical: count('CRITICAL'),
        high: count('HIGH'),
        info: count('INFO'),
        filesScanned: report.filesScanned,
        filesAnalyzed: report.filesAnalyzed,
        failOn,
        failed,
        complete: isComplete(report),
      },
      findings: report.findings,
      notices: report.notices,
    },
    null,
    2,
  );
}
