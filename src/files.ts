import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import picomatch from 'picomatch';
import { NO_SOURCES } from './types.ts';
import type { Notice } from './types.ts';

export type Language = 'js' | 'rust';

export interface Discovery {
  /** Contents of the files worth parsing, by path relative to the report base. */
  candidates: Record<Language, Map<string, string>>;
  /** JavaScript files that handle blockhashes without mentioning nonces: a caller elsewhere may pass one in. */
  builders: Map<string, string>;
  /** Potential local module edges, including consumers of renamed SDK exports. */
  barrels: Map<string, string>;
  /** Folders of the JavaScript packages in the repository, by package name. */
  packages: Map<string, string>;
  filesScanned: number;
  notices: Notice[];
}

const LANGUAGES: Record<string, Language> = {
  '.ts': 'js', '.tsx': 'js', '.mts': 'js', '.cts': 'js', '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js',
  '.rs': 'rust',
};

/** Dependencies, caches and version control. */
const SKIPPED_DIRECTORIES = new Set([
  'node_modules', '.git', '.hg', '.svn', '.yarn', '.pnpm-store', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.anchor',
]);

/** Skipped only beside the manifest that produces them, so that a source folder like `src/build/` is still audited. */
const OUTPUT_DIRECTORIES = new Map([
  ['target', ['Cargo.toml', 'Anchor.toml']],
  ['dist', ['package.json']],
  ['build', ['package.json']],
  ['out', ['package.json']],
  ['coverage', ['package.json']],
]);

const MAX_BYTES = 2 * 1024 * 1024;

/** The legacy Solana client also re-exports BlockhashQuery without mentioning nonce. */
const NEEDLES = ['nonce', 'Nonce', 'NONCE'];
const MODULE_EDGE = /\b(?:from\s*|require\s*\(\s*)['"]/;
/** Every part stops at the end of its line or list: these run on files of up to 2 MB. */
const RE_EXPORT = /^[ \t]*export\s+(\*(\s*as\s+[\w$]+)?|\{[^{}]*\})\s*from\b|^[ \t]*(module\.)?exports\b.*\brequire\(/m;
const BUILDER_NEEDLES = ['blockhash', 'Blockhash', 'lifetimeToken', 'lifetimeSpecifier', 'LifetimeSpecifier', 'lifetimeConstraint'];

/** The directory that reported paths are relative to: the working directory if the target is inside it. */
export function reportBase(target: string, cwd: string): string {
  if (isInside(cwd, target)) return cwd;
  return statSync(target).isDirectory() ? target : dirname(target);
}

function isInside(directory: string, path: string): boolean {
  const steps = relative(directory, path);
  return !isAbsolute(steps) && steps.split(sep)[0] !== '..';
}

export function discover(target: string, base: string, ignore: readonly string[]): Discovery {
  const found: Discovery = {
    candidates: { js: new Map(), rust: new Map() },
    builders: new Map(),
    barrels: new Map(),
    packages: new Map(),
    filesScanned: 0,
    notices: [],
  };
  const isIgnored = ignoreMatcher(ignore, target, base);

  const visitFile = (path: string): void => {
    const language = languageOf(path);
    if (!language) return;
    found.filesScanned++;
    const content = asUtf8(readFileSync(path));
    const isTooLarge = content.length > MAX_BYTES;
    const mentions = (needles: string[]): boolean => needles.some((needle) => content.includes(needle));
    const file = toPosix(relative(base, path));
    if (!mentions(NEEDLES) && !(language === 'rust' && content.includes('BlockhashQuery'))) {
      if (language !== 'js' || isTooLarge) return;
      const text = content.toString('utf8');
      if (mentions(BUILDER_NEEDLES)) found.builders.set(file, text);
      else if (/^index\./.test(basename(path)) || MODULE_EDGE.test(text) || RE_EXPORT.test(text)) found.barrels.set(file, text);
      return;
    }

    if (isTooLarge) {
      found.notices.push({ file, message: 'mentions nonces but was not analysed: larger than 2 MB' });
      return;
    }
    const text = content.toString('utf8');
    if (/\.[mc]?jsx?$/.test(path) && isMinified(text)) {
      found.notices.push({ file, message: 'mentions nonces but was not analysed: looks minified or bundled' });
    } else {
      found.candidates[language].set(file, text);
    }
  };

  const root = realpathSync(target);
  /** Links within the audited directory lead to code that is audited where it is. Following the others could go anywhere. */
  const visitLink = (path: string): void => {
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      return; // broken, or a loop
    }
    if (isInside(root, real) || !(statSync(real).isDirectory() || languageOf(path))) return;
    found.notices.push({ file: toPosix(relative(base, path)), message: 'not followed: symbolic link out of the audited directory' });
  };

  const visitDirectory = (directory: string): void => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    // `cargo vendor` marks each third-party crate it copies in.
    if (entries.some((entry) => entry.name === '.cargo-checksum.json')) return;
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (isIgnored(path)) continue;
      if (entry.isDirectory()) {
        if (!isDependencyOrOutput(directory, entry.name)) visitDirectory(path);
      } else if (entry.isSymbolicLink()) {
        if (!isDependencyOrOutput(directory, entry.name)) visitLink(path);
      } else if (entry.name === 'package.json') {
        const name = packageName(path);
        if (name) found.packages.set(name, toPosix(relative(base, directory)));
      } else if (entry.isFile()) {
        visitFile(path);
      }
    }
  };

  if (statSync(target).isDirectory()) visitDirectory(target);
  else visitFile(target);
  // A wrong path or a broad `--ignore` should not look like a clean report.
  if (found.filesScanned === 0) {
    found.notices.push({ file: toPosix(relative(base, target)) || '.', message: NO_SOURCES });
  }
  return found;
}

/** The language to read a file as, unless it is a declaration file or a minified build. */
function languageOf(path: string): Language | undefined {
  return /\.d\.[mc]?ts$|\.min\.[mc]?js$/.test(path) ? undefined : LANGUAGES[extname(path)];
}

/** Windows tools also write UTF-16, which TypeScript reads as well. It always starts with a byte order mark. */
function asUtf8(content: Buffer): Buffer {
  const mark = content.subarray(0, 2).toString('hex');
  if (mark !== 'fffe' && mark !== 'feff') return content;
  const units = content.subarray(2, content.length - (content.length % 2));
  return Buffer.from((mark === 'fffe' ? units : Buffer.from(units).swap16()).toString('utf16le'));
}

function packageName(manifest: string): string | undefined {
  const text = asUtf8(readFileSync(manifest)).toString('utf8').replace(/^\uFEFF/, '');
  try {
    const name: unknown = JSON.parse(text)?.name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined; // then imports of it are not followed, like those of any other package
  }
}

function isDependencyOrOutput(parent: string, name: string): boolean {
  if (SKIPPED_DIRECTORIES.has(name)) return true;
  return OUTPUT_DIRECTORIES.get(name)?.some((manifest) => existsSync(join(parent, manifest))) ?? false;
}

/** `./tests/` means `tests`. On Windows the shell completes paths with backslashes. */
export const globPattern = (glob: string): string => toPosix(glob).replace(/^\.\//, '').replace(/\/$/, '');

/** Globs apply to paths relative to the audited directory or as printed in the report; a bare name matches anywhere. */
function ignoreMatcher(globs: readonly string[], target: string, base: string): (path: string) => boolean {
  if (globs.length === 0) return () => false;
  const matchers = globs.map((glob) => {
    const pattern = globPattern(glob);
    return picomatch(pattern, { dot: true, basename: !pattern.includes('/') });
  });
  return (path) => [target, base].some((root) => matchers.some((matches) => matches(toPosix(relative(root, path)))));
}

const isMinified = (text: string): boolean => text.length / (text.split('\n').length || 1) > 500;

const toPosix = (path: string): string => (sep === '/' ? path : path.split(sep).join('/'));
