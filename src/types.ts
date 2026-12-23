export const SEVERITIES = ['INFO', 'HIGH', 'CRITICAL'] as const;
export type Severity = (typeof SEVERITIES)[number];

export type RuleId = 'dnt-lifetime-usage' | 'dnt-rpc-or-offline-flow' | 'nonce-account-management';

export interface Finding {
  ruleId: RuleId;
  severity: Severity;
  /** Path with `/` separators, relative to the report's base directory. */
  file: string;
  /** 1-based. */
  line: number;
  /** 1-based, in UTF-16 code units (what editors and SARIF's `utf16CodeUnits` use). */
  column: number;
  /** 1-based and exclusive, clipped to the end of `line`. */
  endColumn: number;
  /** The source line, trimmed. */
  snippet: string;
  /** The hash of the line that GitHub computes to recognise an alert after the code around it has moved. */
  fingerprint: string;
  /** One sentence: what SIMD-0723 does to this code. */
  why: string;
  /** The concrete next step. */
  remediation: string;
}

/** Something the user should know about coverage, such as a file that was not analysed. */
export interface Notice {
  file: string;
  message: string;
}

export interface Report {
  findings: Finding[];
  notices: Notice[];
  /** Source files looked at. */
  filesScanned: number;
  /** The subset that mentions nonces, or a transaction blockhash that one could reach, and was therefore parsed. */
  filesAnalyzed: number;
}

/** The one notice that is not a gap: there was nothing to audit. */
export const NO_SOURCES = 'no JavaScript, TypeScript or Rust files found';

/** Whether every file that matters was read and analysed in full, so that no findings means none were there. */
export const isComplete = ({ notices }: Pick<Report, 'notices'>): boolean => notices.every(({ message }) => message === NO_SOURCES);

export const atLeast = (severity: Severity, threshold: Severity): boolean =>
  SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf(threshold);

/** What the analyser of one language returns. */
export interface Analysis {
  findings: RawFinding[];
  /** Files with syntax errors, analysed as far as possible. */
  malformed: string[];
  /** Files left out because following their nesting overflows the call stack. */
  tooDeep: string[];
  /** Traversal stopped before reaching every potential source. */
  limited: string[];
  /** Files left out after an unrecoverable parser or analyser error, and what it was. */
  failed: { file: string; reason: string }[];
}

/** A source range plus the advice that applies to it. */
export interface RawFinding {
  file: string;
  start: number;
  end: number;
  advice: Advice;
}

export interface Advice {
  ruleId: RuleId;
  why: string;
  remediation: string;
}
