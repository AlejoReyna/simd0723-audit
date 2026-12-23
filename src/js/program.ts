import { posix } from 'node:path';
import { ts } from 'ts-morph';

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** What imports can lead to besides the files being audited. Paths are relative, like those of the files. */
export interface Surroundings {
  /** Files that only pass on what they import, like an `index.ts`. Parsed only if an import leads to them. */
  barrels: ReadonlyMap<string, string>;
  /** Folders of the packages in the repository, by package name. */
  packages: ReadonlyMap<string, string>;
}

/** A renamed SDK import can lose every lexical hint at the next module boundary.
 * Walk reverse local import edges only from files that can export a nonce API. */
export function includeConsumers(sources: Map<string, string>, surroundings: Surroundings): void {
  const { barrels, packages } = surroundings;
  const pending = [...sources].filter(([, text]) => /\b(?:export|exports)\b/.test(text) && /nonce/i.test(text)).map(([file]) => file);
  if (!pending.length || !barrels.size) return;
  const files = new Map([...barrels, ...sources].map(([file, text]) => ['/' + file, text]));
  const resolve = createResolver(files, packages);
  const consumers = new Map<string, string[]>();
  for (const [file, text] of barrels) {
    for (const match of text.matchAll(/\b(?:from\s*|require\s*\(\s*)['"]([^'"\r\n]+)['"]/g)) {
      const dependency = resolve(match[1]!, '/' + file)?.slice(1);
      if (!dependency) continue;
      const list = consumers.get(dependency) ?? [];
      list.push(file);
      consumers.set(dependency, list);
    }
  }
  for (const file of pending) {
    for (const consumer of consumers.get(file) ?? []) {
      if (sources.has(consumer)) continue;
      const text = barrels.get(consumer)!;
      sources.set(consumer, text);
      if (/\b(?:export|exports)\b/.test(text)) pending.push(consumer);
    }
  }
}

/**
 * Builds a TypeScript program over exactly the given files. Nothing is read from disk and dependencies are
 * left unresolved: the checker is used for lexical scoping and for following imports between the files.
 *
 * @param sources text of the files to load, keyed by relative path; they become `/path` in the program
 */
export function createProgram(sources: ReadonlyMap<string, string>, { barrels, packages }: Surroundings): ts.Program {
  const files = new Map([...barrels, ...sources].map(([path, text]) => [`/${path}`, text]));
  const resolveLocal = createResolver(files, packages);

  const host: ts.CompilerHost = {
    getSourceFile: (path, languageVersionOrOptions) => {
      const text = files.get(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersionOrOptions, true);
    },
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (path) => files.has(path),
    readFile: (path) => files.get(path),
    resolveModuleNameLiterals: (literals, from) =>
      literals.map(({ text }) => {
        const resolved = resolveLocal(text, from);
        if (!resolved) return { resolvedModule: undefined };
        return { resolvedModule: { resolvedFileName: resolved, extension: posix.extname(resolved), isExternalLibraryImport: false } };
      }),
  };

  return ts.createProgram({
    rootNames: [...sources.keys()].map((path) => `/${path}`),
    host,
    options: {
      allowJs: true,
      noLib: true,
      types: [],
      jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      // Otherwise files without imports share one global scope and their top-level names collide.
      moduleDetection: ts.ModuleDetectionKind.Force,
    },
  });
}

/** Far more nesting than people write (up to about 120 levels), and well below what overflows the call stack. */
const DEEP_NESTING = 250;

/** Whether a file can overflow the call stack, like a generated expression with thousands of operands. */
export function isDeeplyNested(path: string, text: string): boolean {
  let level: ts.Node[];
  try {
    level = [ts.createSourceFile(path, text, ts.ScriptTarget.ESNext)];
  } catch {
    return true; // too deep for the parser itself
  }
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > DEEP_NESTING) return true;
    level = level.flatMap(childrenOf);
  }
  return false;
}

function childrenOf(node: ts.Node): ts.Node[] {
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => void children.push(child));
  return children;
}

/** Finds the file a specifier leads to, if it is one of the given ones. */
function createResolver(
  files: ReadonlyMap<string, string>,
  packages: ReadonlyMap<string, string>,
): (specifier: string, from: string) => string | undefined {
  const suffixes = ['', ...EXTENSIONS, ...EXTENSIONS.map((extension) => `/index${extension}`)];
  const fileAt = (...stems: string[]): string | undefined => {
    for (const stem of stems) for (const suffix of suffixes) if (files.has(stem + suffix)) return stem + suffix;
    return undefined;
  };

  // By the last part of the specifiers that lead to them: `x` for both `/lib/x.ts` and `/lib/x/index.ts`.
  const byName = new Map<string, { stem: string; path: string }[]>();
  for (const path of files.keys()) {
    const stem = path.replace(/\.[mc]?[jt]sx?$/, '').replace(/\/index$/, '');
    const name = posix.basename(stem);
    const same = byName.get(name);
    if (same) same.push({ stem, path });
    else byName.set(name, [{ stem, path }]);
  }

  return (specifier, from) => {
    if (specifier.startsWith('.')) {
      const base = posix.join(posix.dirname(from), specifier).replace(/\/$/, '');
      return fileAt(base, withoutJs(base));
    }

    // Another package of the same repository: `@acme/tx`, `@acme/tx/build`, `@acme/tx/dist/src/build.js`.
    const [, name = '', inside] = /^((?:@[^/]+\/)?[^/]+)(?:\/(?:dist\/)?(.+))?$/.exec(specifier) ?? [];
    const folder = packages.get(name);
    if (folder !== undefined) {
      const stem = withoutJs(inside ?? 'index');
      return fileAt(posix.join('/', folder, 'src', stem), posix.join('/', folder, stem));
    }

    // The usual `@/lib/x`, `~/lib/x` and `src/lib/x`. A monorepo can have several: take the one nearest to the importer.
    const tail = withoutJs(/^(?:[@~]\/|(?=src\/))(.+)$/.exec(specifier)?.[1] ?? '');
    if (!tail) return undefined;
    const matches = (byName.get(posix.basename(tail)) ?? [])
      .filter(({ stem }) => stem.endsWith(`/${tail}`))
      .map(({ path }) => ({ path, shared: sharedFolders(path, from) }))
      .sort((a, b) => b.shared - a.shared);
    return matches[0] && matches[0].shared !== matches[1]?.shared ? matches[0].path : undefined;
  };
}

/** `./a.js` usually names `./a.ts`. */
const withoutJs = (path: string): string => path.replace(/\.[mc]?jsx?$/, '');

function sharedFolders(a: string, b: string): number {
  const [left, right] = [a.split('/'), b.split('/')];
  const end = left.findIndex((folder, index) => folder !== right[index]);
  return end === -1 ? left.length : end;
}
