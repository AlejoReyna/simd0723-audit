#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { parseArgs } from 'node:util';
import { audit } from './audit.ts';
import { globPattern } from './files.ts';
import { renderJson } from './report/json.ts';
import { renderSarif } from './report/sarif.ts';
import { printable, renderText } from './report/text.ts';
import type { Notice, Severity } from './types.ts';
import { atLeast, isComplete } from './types.ts';

const HELP = `Usage: simd0723-audit <path> [options]

Finds code in Solana repositories (TypeScript, JavaScript and Rust) that breaks
when SIMD-0723 removes durable nonce transactions.

Options:
  --format <text|json|sarif>       Output format (default: text)
  --severity <info|high|critical>  Lowest severity to report (default: info)
  --fail-on <high|critical>        Exit 1 on findings at or above this severity
                                   (default: high, or critical with --severity critical)
  --ignore <glob>                  Skip matching paths; can be repeated
  --allow-incomplete               Exit 0 instead of 2 when nothing was found but some
                                   files could not be analysed in full
  -h, --help                       Show this help
  -v, --version                    Show the version

Exit codes:
  0  nothing at or above --fail-on, and every file that matters was analysed in full
  1  findings at or above --fail-on
  2  the audit could not run, or found nothing but could not analyse every file in full
`;

class UsageError extends Error {}

async function main(argv: string[]): Promise<number> {
  const started = performance.now();
  const { values, positionals } = parse(argv);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

  if (values.help) return print(HELP);
  if (values.version) return print(`${version}\n`);

  const path = positionals[0];
  if (!path) throw new UsageError('missing <path>');
  if (positionals.length > 1) throw new UsageError(`expected one <path>, got ${positionals.length}: ${positionals.join(', ')}`);

  const format = choice('--format', values.format, ['text', 'json', 'sarif'] as const) ?? 'text';
  const severity = severityOption('--severity', values.severity, ['info', 'high', 'critical']) ?? 'INFO';
  const failOn = severityOption('--fail-on', values['fail-on'], ['high', 'critical']) ?? (severity === 'CRITICAL' ? 'CRITICAL' : 'HIGH');

  const ignore = values.ignore ?? [];
  if (!ignore.every(globPattern)) throw new UsageError('--ignore needs a glob');

  const all = await audit(path, { ignore });
  const report = { ...all, findings: all.findings.filter((finding) => atLeast(finding.severity, severity)) };
  // The gate looks at everything found: --severity only changes what is shown.
  const failed = all.findings.some((finding) => atLeast(finding.severity, failOn));
  const context = { version, failOn, failed };

  if (format === 'json') print(`${renderJson(report, context)}\n`);
  else if (format === 'sarif') print(`${renderSarif(report, context)}\n`);
  else {
    const text = renderText(report, context, {
      color: process.stdout.hasColors?.() ?? false,
      width: Math.max(40, Math.min(process.stdout.columns ?? 100, 110)),
      hidden: all.findings.length - report.findings.length,
      seconds: (performance.now() - started) / 1000,
    });
    print(`${text}\n`);
  }
  // The text report ends with the notices, but one that goes to a file or another program can hide them.
  if (format !== 'text') warn(report.notices);
  if (failed) return 1;
  if (isComplete(report) || values['allow-incomplete']) return 0;
  complain('nothing at or above --fail-on, but not every file was analysed in full: review those files, then --ignore them or pass --allow-incomplete');
  return 2;
}

function warn([first, ...others]: readonly Notice[]): void {
  if (!first) return;
  const rest = others.length > 0 ? ` (and ${others.length} more in the report's notices)` : '';
  complain(`notice: ${first.file}: ${first.message}${rest}`);
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: 'string' },
        severity: { type: 'string' },
        'fail-on': { type: 'string' },
        ignore: { type: 'string', multiple: true },
        'allow-incomplete': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function choice<T extends string>(flag: string, value: string | undefined, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  const found = allowed.find((option) => option === value.toLowerCase());
  if (!found) throw new UsageError(`${flag} must be one of ${allowed.join(', ')}; got "${value}"`);
  return found;
}

const severityOption = (flag: string, value: string | undefined, allowed: readonly string[]): Severity | undefined =>
  choice(flag, value, allowed)?.toUpperCase() as Severity | undefined;

function print(text: string): number {
  process.stdout.write(text);
  return 0;
}

/** File names come from the audited repository, so keep escape sequences in them from reaching the terminal. */
const complain = (message: string): boolean => process.stderr.write(`simd0723-audit: ${printable(message)}\n`);

// `simd0723-audit . | head` closes the pipe early; that is not a failure. A full disk is, and must not exit 1 like findings do.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') return;
  complain(`cannot write the report: ${error.message}`);
  process.exit(2);
});

// Roughly halves start-up on repeat runs; the parsers are large. Node 22 has it from 22.8 on.
nodeModule.enableCompileCache?.();

try {
  // Not process.exit(): that can cut off output still being written to a pipe.
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.exitCode = 2;
  complain((error as Error).message);
  if (error instanceof UsageError) process.stderr.write('Run simd0723-audit --help for usage.\n');
}
