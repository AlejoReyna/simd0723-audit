import { readFileSync } from 'node:fs';
import { Language, Parser } from 'web-tree-sitter';
import type { TreeCursor } from 'web-tree-sitter';

/** A plain copy of a syntax node: cheap to walk repeatedly, and it outlives the WASM tree. */
export class Node {
  readonly type: string;
  /** Offsets into `source`, in UTF-16 code units. */
  readonly start: number;
  readonly end: number;
  /** The grammar's name for this child's role in its parent, such as `value` or `arguments`. */
  readonly field: string | undefined;
  readonly parent: Node | undefined;
  readonly children: Node[] = [];
  private readonly source: string;

  constructor(type: string, start: number, end: number, field: string | undefined, parent: Node | undefined, source: string) {
    this.type = type;
    this.start = start;
    this.end = end;
    this.field = field;
    this.parent = parent;
    this.source = source;
  }

  get text(): string {
    return this.source.slice(this.start, this.end);
  }

  child(field: string): Node | undefined {
    return this.children.find((child) => child.field === field);
  }
}

export interface ParsedFile {
  root: Node;
  /** The parser had to recover from a syntax error, so parts of the file may be misread. */
  hasErrors: boolean;
}

export type Parse = (source: string) => ParsedFile;

export async function createRustParser(): Promise<Parse> {
  await Parser.init();
  const grammar = new URL('../../grammars/tree-sitter-rust.wasm', import.meta.url);
  const parser = new Parser();
  parser.setLanguage(await Language.load(new Uint8Array(readFileSync(grammar))));

  return (source) => {
    const tree = parser.parse(source)!;
    const cursor = tree.walk();
    try {
      const root = copy(cursor, 0, undefined, source, undefined, parser);
      return { root, hasErrors: tree.rootNode.hasError };
    } finally {
      cursor.delete();
      tree.delete();
    }
  };
}

/** Macro arguments are re-parsed as `[...]` inside this wrapper; a macro's own grammar is not known. */
const PREFIX = 'fn m(){[';
const SUFFIX = '];}';

function copy(cursor: TreeCursor, shift: number, parent: Node | undefined, source: string, type: string | undefined, parser: Parser): Node {
  const node = new Node(
    type ?? cursor.nodeType,
    cursor.startIndex + shift,
    cursor.endIndex + shift,
    cursor.currentFieldName ?? undefined,
    parent,
    source,
  );
  if (!cursor.gotoFirstChild()) return node;
  do {
    // `_` holds a place in patterns: in `(_, hash)` the hash comes second.
    const isKept = cursor.nodeIsNamed ? !/^(line|block)_comment$/.test(cursor.nodeType) : cursor.nodeType === '_';
    if (!isKept) continue;
    if (cursor.nodeType === 'token_tree' && node.type === 'macro_invocation') {
      const args = parseMacroArguments(cursor.startIndex + shift, cursor.endIndex + shift, node, source, parser);
      if (args) node.children.push(args);
      continue;
    }
    node.children.push(copy(cursor, shift, node, source, undefined, parser));
  } while (cursor.gotoNextSibling());
  cursor.gotoParent();
  return node;
}

/** Reads the arguments of `vec![...]`, `assert_eq!(...)` and friends as a list of expressions, when they are one. */
function parseMacroArguments(start: number, end: number, macro: Node, source: string, parser: Parser): Node | undefined {
  const inner = source.slice(start + 1, end - 1);
  if (!/^vec$|::vec$/.test(macro.child('macro')?.text ?? '') && !/nonce/i.test(inner)) return undefined;
  const tree = parser.parse(PREFIX + inner + SUFFIX)!;
  const cursor = tree.walk();
  try {
    if (tree.rootNode.hasError) return undefined;
    while (cursor.nodeType !== 'array_expression') {
      if (!cursor.gotoFirstChild()) return undefined;
      while (!/^(function_item|block|expression_statement|array_expression)$/.test(cursor.nodeType)) {
        if (!cursor.gotoNextSibling()) return undefined;
      }
    }
    return copy(cursor, start + 1 - PREFIX.length, macro, source, 'macro_arguments', parser);
  } finally {
    cursor.delete();
    tree.delete();
  }
}
