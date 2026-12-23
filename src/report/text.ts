import { RULES } from '../rules.ts';
import { isComplete } from '../types.ts';
import type { Report, Severity } from '../types.ts';
import type { ReportContext } from './json.ts';

export interface TextOptions {
  color: boolean;
  width: number;
  /** Findings that `--severity` left out of the report. */
  hidden: number;
  seconds: number;
}

const COLOR: Record<Severity, string> = { CRITICAL: '1;31', HIGH: '1;33', INFO: '1;36' };

export function renderText(report: Report, { failOn, failed }: ReportContext, options: TextOptions): string {
  const paint = (code: string, text: string): string => (options.color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const dim = (text: string): string => paint('2', text);
  const lines: string[] = [];

  for (const rule of RULES) {
    const findings = report.findings.filter((finding) => finding.ruleId === rule.id);
    if (findings.length === 0) continue;
    lines.push(`${paint(COLOR[rule.severity], rule.severity)}  ${rule.id}  ${dim(rule.title)}`, '');
    for (const finding of findings) {
      lines.push(
        `  ${paint('1', printable(`${finding.file}:${finding.line}:${finding.column}`))}`,
        `    ${truncate(printable(finding.snippet), options.width - 4)}`,
        ...wrap(finding.why, options.width - 9).map((line, index) => `    ${dim(index === 0 ? 'why' : '   ')}  ${line}`),
        ...wrap(finding.remediation, options.width - 9).map((line, index) => `    ${dim(index === 0 ? 'fix' : '   ')}  ${line}`),
        '',
      );
    }
  }

  lines.push(
    ...table([
      ['SEVERITY', 'RULE', 'FINDINGS', 'FILES', 'AFTER ACTIVATION'],
      ...RULES.map((rule) => {
        const findings = report.findings.filter((finding) => finding.ruleId === rule.id);
        const files = new Set(findings.map((finding) => finding.file)).size;
        return [rule.severity, rule.id, String(findings.length), String(files), rule.afterActivation];
      }),
    ]).map((line, index) => (index === 0 ? dim(line) : line)),
    '',
  );

  for (const notice of report.notices) lines.push(paint('33', printable(`notice: ${notice.file}: ${notice.message}`)));
  if (options.hidden > 0) lines.push(`${options.hidden} more below --severity not shown.`);
  const threshold = `at or above --fail-on ${failOn.toLowerCase()}`;
  const verdict = failed
    ? paint('1;31', `FAIL: findings ${threshold}`)
    : isComplete(report)
      ? paint('1;32', `PASS: nothing ${threshold}`)
      : paint('1;33', `INCOMPLETE: nothing ${threshold} in the code that was analysed; see the notices`);
  lines.push(
    dim(`${report.filesScanned} ${report.filesScanned === 1 ? 'file' : 'files'} scanned, ${report.filesAnalyzed} parsed, ${options.seconds.toFixed(2)}s`),
    verdict,
  );
  return lines.join('\n');
}

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) =>
    row
      .map((cell, column) => (column === 2 || column === 3 ? cell.padStart(widths[column]!) : cell.padEnd(widths[column]!)))
      .join('  ')
      .trimEnd(),
  );
}

/** Source code and file names come from the audited repository, so keep escape sequences in them from reaching the terminal. */
export const printable = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ');

const truncate = (text: string, width: number): string => (text.length > width ? `${text.slice(0, width - 3)}...` : text);

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  return [...lines, line];
}
