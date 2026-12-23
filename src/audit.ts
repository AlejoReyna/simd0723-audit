import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { discover, reportBase } from './files.ts';
import { lineHashes } from './fingerprint.ts';
import { severityOf } from './rules.ts';
import type { Analysis, Finding, RawFinding, Report } from './types.ts';
import { SEVERITIES } from './types.ts';

export interface AuditOptions {
  /** Glob patterns to skip, relative to the audited directory. */
  ignore?: readonly string[];
  /** Reported paths are relative to this if the target is inside it. Defaults to the working directory. */
  cwd?: string;
}

/** Audits a file or directory. Throws if it does not exist or a file cannot be analysed. */
export async function audit(path: string, { ignore = [], cwd = process.cwd() }: AuditOptions = {}): Promise<Report> {
  const target = resolve(cwd, path);
  if (!existsSync(target)) throw new Error(`no such file or directory: ${path}`);

  const { candidates, builders, barrels, packages, filesScanned, notices } = discover(target, reportBase(target, cwd), ignore);
  const analyses: Analysis[] = [];

  // The parsers are most of the start-up cost, so load only what this repository needs.
  if (candidates.js.size > 0) {
    for (const [file, text] of builders) candidates.js.set(file, text);
    const { includeConsumers } = await import('./js/program.ts');
    includeConsumers(candidates.js, { barrels, packages });
    const { auditJs } = await import('./js/detect.ts');
    analyses.push(auditJs(candidates.js, { barrels, packages }));
  }
  if (candidates.rust.size > 0) {
    const { auditRust } = await import('./rust/detect.ts');
    analyses.push(await auditRust(candidates.rust));
  }

  const sources = new Map([...candidates.js, ...candidates.rust]);
  const tooDeep = analyses.flatMap((analysis) => analysis.tooDeep);
  const failed = analyses.flatMap((analysis) => analysis.failed);
  notices.push(
    ...failed.map(({ file, reason }) => ({ file, message: `not analysed: parser or analysis failure (${reason})` })),
    ...tooDeep.map((file) => ({ file, message: 'not analysed: nested too deeply' })),
    ...analyses.flatMap(({ limited }) => limited).map((file) => ({ file, message: 'analysis budget exhausted; findings may be incomplete' })),
    ...analyses.flatMap(({ malformed }) => malformed).map((file) => ({ file, message: 'parsed with syntax errors; findings may be incomplete' })),
  );
  const hashes = new Map<string, string[]>();
  const hashesOf = (file: string, text: string): string[] => {
    const known = hashes.get(file) ?? lineHashes(text);
    hashes.set(file, known);
    return known;
  };
  return {
    findings: analyses
      .flatMap(({ findings }) => findings)
      .map((finding) => {
        const text = sources.get(finding.file)!;
        return locate(finding, text, hashesOf(finding.file, text));
      })
      .sort(bySeverityThenPosition),
    notices,
    filesScanned,
    filesAnalyzed: sources.size - [...failed.map(({ file }) => file), ...tooDeep].filter((file) => sources.has(file)).length,
  };
}

function locate({ file, start, end, advice }: RawFinding, text: string, hashes: readonly string[]): Finding {
  const previous = text.lastIndexOf('\n', start - 1);
  // Editors and code scanning do not count a byte order mark as a column.
  const lineStart = previous === -1 && text.startsWith('\uFEFF') ? 1 : previous + 1;
  const newline = text.indexOf('\n', start);
  const lineEnd = newline === -1 ? text.length : newline;
  const content = text.slice(lineStart, lineEnd);
  const clippedEnd = Math.min(end, lineStart + content.trimEnd().length);
  const line = text.slice(0, lineStart).split('\n').length;
  return {
    ruleId: advice.ruleId,
    severity: severityOf(advice.ruleId),
    file,
    line,
    column: start - lineStart + 1,
    endColumn: Math.max(clippedEnd, start + 1) - lineStart + 1,
    snippet: content.trim(),
    fingerprint: hashes[line - 1]!,
    why: advice.why,
    remediation: advice.remediation,
  };
}

function bySeverityThenPosition(a: Finding, b: Finding): number {
  return (
    SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) ||
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    a.line - b.line ||
    a.column - b.column
  );
}
