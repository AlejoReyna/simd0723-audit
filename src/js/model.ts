import { ts } from 'ts-morph';
import { hasWord, mentionsNonce, namesNonceValue } from '../names.ts';

/** What builds a System `AdvanceNonceAccount` instruction. */
export const ADVANCE_CALLS = new Set(['nonceAdvance', 'getAdvanceNonceAccountInstruction', 'createAdvanceNonceAccountInstruction', 'advanceNonceAccount']);

/** Which kinds of blockhash can reach an expression. A bit set: one variable may hold either. */
export const NONCE = 1;
export const RECENT = 2;
/** An opaque literal gives no evidence that a nonce account supplied it. */
export const LITERAL = 4;

/** Where a name comes from. */
export interface Origin {
  /** Package name or unresolved specifier. Undefined for globals and for code in the audited files. */
  module: string | undefined;
  /** Declared in the audited files, so its own body is audited separately. */
  local: boolean;
  /** Names from the module down to the thing itself: `web3.SystemProgram.nonceAdvance`. */
  path: string[];
}

/** An abstract value: just enough structure to follow a nonce from its account to a blockhash slot. */
export type Shape =
  | { kind: 'hash'; flags: number; source?: ts.Node }
  /** web3.js `NonceAccount`, its RPC response wrapper, and Kit's `Account<Nonce>` / `Nonce`. */
  | { kind: 'nonceAccount' | 'nonceResponse' | 'kitNonceAccount' | 'kitNonceData'; source: ts.Node }
  /** The result of `getLatestBlockhash`, with or without its RPC wrapper. */
  | { kind: 'blockhashInfo' }
  /** A program-owned authorization or account, even if its members are called nonce. */
  | { kind: 'replacement' }
  | { kind: 'instance'; node: ts.NewExpression; declaration: ts.ClassDeclaration }
  | { kind: 'object'; node: ts.ObjectLiteralExpression }
  | { kind: 'array'; node: ts.ArrayLiteralExpression }
  /** A list, set or map known only by what it can contain, in no particular order. */
  | { kind: 'list'; elements: Shape[] }
  /** Not resolvable; `hints` are the names met on the way, `param` the parameter it came in through. */
  | { kind: 'unknown'; hints: string[]; param?: ParameterPath };

export interface ParameterPath {
  declaration: ts.ParameterDeclaration;
  path: string[];
  /** What is passed counts only if it was read from a nonce account: by its name it is a replacement program's own nonce. */
  storedOnly?: boolean;
}

export interface Lifetime {
  flags: number;
  /** RPC calls that fetched the nonce. */
  sources: ts.Node[];
}

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.ConstructorDeclaration;

export const SOLANA_MODULE = /(^|[/@-])(solana|anchor|gill|helius|jito|metaplex|coral-xyz|project-serum|sqds)([/-]|$)/;
/** Programs that replace durable nonces. They have nonces of their own, which SIMD-0723 does not affect. */
export const REPLACEMENT_MODULE = /programmatic-signer|blueshift-gg\/vector/;
/** Packages whose generated clients cover the System Program, as opposed to other programs' nonces. */
const SYSTEM_PROGRAM_CLIENT = /^(@solana-program\/system|gill)(\/|$)/;

export const BLOCKHASH_CALLS = new Set(['getLatestBlockhash', 'getLatestBlockhashAndContext', 'getRecentBlockhash']);
const KIT_FETCHES = new Set(['fetchNonce', 'fetchMaybeNonce', 'fetchAllNonce', 'fetchAllMaybeNonce']);
/** Return their receiver (or first argument) unchanged as far as lifetimes are concerned. */
const TRANSPARENT_METHODS = new Set(['toString', 'toBase58', 'trim', 'send', 'catch']);
const TRANSPARENT_FUNCTIONS = new Set(['String', 'blockhash', 'nonce', 'encode', 'decode', 'freeze']);

/** The step into a list at a position that is not known. */
const ANY = '*';
const isPosition = (step: string): boolean => step === ANY || /^\d+$/.test(step);
/** Return one element of a list or map. */
const ELEMENT_METHODS = new Set(['at', 'find', 'findLast', 'get', 'pop', 'shift']);
/** Return some or all of the elements, possibly in another order. */
const SUBLIST_METHODS = new Set(['entries', 'filter', 'from', 'reverse', 'slice', 'sort', 'splice', 'toReversed', 'toSorted', 'values']);
/** Call a function with each element. */
const CALLBACK_METHODS = new Set(['filter', 'find', 'findLast', 'flatMap', 'forEach', 'map']);

/** Functions that return the transaction they are given. */
const RETURNS_FIRST_ARGUMENT = /^(sign|partiallySign|compileTransaction|decompileTransaction)/;
const RETURNS_LAST_ARGUMENT = /^(append|prepend|setTransactionMessage|addSigners)/;
const RETURNS_RECEIVER = new Set(['add', 'compileToV0Message', 'compileToLegacyMessage', 'compileMessage']);
/** web3.js and the wallet adapter fetch a recent blockhash here when the transaction has none. */
const FILLS_IN_BLOCKHASH = new Set(['sendTransaction', 'sendAndConfirmTransaction', 'sendAndConfirm', 'signAndSendTransaction']);

const MAX_DEPTH = 24;
/** Bounds the work per question asked, which could otherwise explode where many assignments refer to each other. */
const MAX_STEPS = 5000;
/** Alternatives kept per variable. They would multiply where variables refer to each other. */
const MAX_SHAPES = 200;

export class Model {
  private readonly checker: ts.TypeChecker;
  private readonly identifiers = new Map<string, ts.Identifier[]>();
  /** The local names of imports, `require`d values and renamed exports. */
  private readonly importedNames: ts.Identifier[] = [];
  private aliases: Map<ts.Symbol, string[]> | undefined;
  private readonly writes = new Map<ts.Symbol, ts.Expression[]>();
  /** What is assigned to the members of one variable: `draft.hash = x`, `draft['hash'] = x`. */
  private readonly memberWrites = new Map<ts.Symbol, Map<string, ts.Expression[]>>();
  /** The `.add()` calls on one transaction, including those through aliases. */
  private readonly appends = new Map<ts.Symbol, Map<string, ts.CallExpression[]>>();
  /** What is put into lists and maps: `list.push(x)`, `map.set(key, x)`, `list[i] = x`. */
  private readonly additions = new Map<ts.Symbol, ts.Expression[]>();
  /** The calls that put something in a list, by the variable that first held it. */
  private readonly insertions = new Map<ts.Symbol, ts.CallExpression[]>();
  private readonly symbols = new Map<ts.Node, ts.Symbol | undefined>();
  private readonly ids = new Map<object, number>();
  private readonly known = new Map<object, Shape[]>();
  private readonly lifetimes = new Map<object, Lifetime>();
  private readonly active = new Set<object>();
  private depth = 0;
  private steps = 0;
  private cuts = 0;
  private originDepth = 0;
  readonly limited = new Set<string>();

  limit(node: ts.Node): void {
    this.limited.add(node.getSourceFile().fileName.slice(1));
  }

  /** Parameters and local types used to construct ConsumeNonce execution messages. */
  private readonly executionInputs = new Set<ts.Symbol>();
  private readonly executionBuilders = new Set<ts.Node>();
  /** Functions that build a System `AdvanceNonceAccount`. A nonce passed to one can be the lifetime it goes with. */
  private readonly systemBuilders = new Set<ts.Node>();
  private readonly modules = new Map<ts.SourceFile, string[]>();

  constructor(program: ts.Program, files: readonly ts.SourceFile[]) {
    this.checker = program.getTypeChecker();
    for (const file of files) {
      this.index(file);
      this.modules.set(file, importedModules(file));
    }
  }

  /** Whether a file is Solana code, for names that other ecosystems use too. */
  usesSolana(file: ts.SourceFile): boolean {
    return (this.modules.get(file) ?? []).some((module) => SOLANA_MODULE.test(module));
  }

  isExecutionInput(node: ts.Identifier): boolean {
    const symbol = this.symbolOf(node);
    return !!symbol && this.executionInputs.has(symbol);
  }

  private isReplacementType(symbol: ts.Symbol): boolean {
    return this.declaredTypes(symbol).some(({ module }) => REPLACEMENT_MODULE.test(module ?? ''));
  }

  private index(node: ts.Node): void {
    if (ts.isIdentifier(node)) {
      const same = this.identifiers.get(node.text);
      if (same) same.push(node);
      else this.identifiers.set(node.text, [node]);
      if (isImportedName(node)) this.importedNames.push(node);
    } else if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
      this.indexWrite(unwrap(node.left), node.right);
    } else if (ts.isCallExpression(node)) {
      this.indexAddition(node);
      const origin = this.originOf(node.expression);
      if (ADVANCE_CALLS.has(origin.path.at(-1)!)) this.systemBuilders.add(enclosingFunction(node));
      if (origin.path.at(-1) === 'getConsumeNonceInstruction' && REPLACEMENT_MODULE.test(origin.module ?? '')) {
        const fn = enclosingFunction(node);
        if (isFunction(fn)) {
          this.executionBuilders.add(fn);
          for (const { type } of fn.parameters) {
            const symbol = type && ts.isTypeReferenceNode(type) && this.symbolOf(type.typeName);
            if (symbol) this.executionInputs.add(symbol);
          }
        }
      }
    }
    ts.forEachChild(node, (child) => this.index(child));
  }

  private indexAddition(call: ts.CallExpression): void {
    const { expression, arguments: args } = call;
    const callee = unwrap(expression);
    if (!ts.isPropertyAccessExpression(callee) || args.length === 0) return;
    if (callee.name.text === 'add') {
      const [owner, path] = this.address(callee.expression, 'add');
      if (owner) {
        const calls = this.appends.get(owner) ?? new Map<string, ts.CallExpression[]>();
        this.appends.set(owner, calls);
        append(calls, path, call);
      }
      return;
    }
    if (isInsertion(call)) append(this.insertions, this.listAt(callee.expression), call);
    const isMapEntry = callee.name.text === 'set' && args.length === 2 && !ts.isStringLiteralLike(args[0]!);
    if (!isMapEntry && !/^(push|unshift)$/.test(callee.name.text)) return;
    for (const value of isMapEntry ? args.slice(1) : args) {
      append(this.additions, this.variableAt(callee.expression), ts.isSpreadElement(value) ? value.expression : value);
    }
  }

  private indexWrite(target: ts.Expression, value: ts.Expression): void {
    if (ts.isIdentifier(target)) {
      append(this.writes, this.symbolOf(target), value);
    } else if (ts.isPropertyAccessExpression(target)) {
      append(this.writes, this.symbolOf(target.name), value);
      this.indexMember(target.expression, target.name.text, value);
    } else if (ts.isElementAccessExpression(target)) {
      const key = unwrap(target.argumentExpression);
      if (ts.isStringLiteralLike(key)) this.indexMember(target.expression, key.text, value);
      else append(this.additions, this.variableAt(target.expression), value);
    }
  }

  /** A concrete root and the full access path, shared by reads and writes through local aliases. */
  private address(owner: ts.Expression, field: string): [ts.Symbol | undefined, string] {
    let node = unwrap(owner);
    for (let depth = 0; ; depth++) {
      if (depth >= MAX_DEPTH) {
        this.limit(owner);
        return [undefined, field];
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const key = memberKey(node);
        if (!key || node.expression.kind === ts.SyntaxKind.ThisKeyword) break;
        field = key + '.' + field;
        node = unwrap(node.expression);
        continue;
      }
      if (!ts.isIdentifier(node)) break;
      const symbol = this.symbolOf(node);
      const decl = symbol?.valueDeclaration;
      if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer || !ts.isIdentifier(decl.name)) break;
      const init = unwrap(decl.initializer);
      if (!ts.isIdentifier(init) && !ts.isPropertyAccessExpression(init) && !ts.isElementAccessExpression(init)) break;
      node = init;
    }
    return [this.variableAt(node), field];
  }

  private indexMember(receiver: ts.Expression, field: string, value: ts.Expression): void {
    const [owner, name] = this.address(receiver, field);
    if (!owner) return;
    const members = this.memberWrites.get(owner) ?? new Map<string, ts.Expression[]>();
    this.memberWrites.set(owner, members);
    append(members, name, value);
  }

  /** The variable that first held the list an expression names, or the property that holds it. */
  private listAt(expression: ts.Expression): ts.Symbol | undefined {
    const [root, path] = ts.isIdentifier(unwrap(expression)) ? this.address(expression, '') : [];
    return root && path === '' ? root : this.variableAt(expression);
  }

  /** The variable or property that an expression names. */
  private variableAt(expression: ts.Expression): ts.Symbol | undefined {
    const node = unwrap(expression);
    if (ts.isPropertyAccessExpression(node)) return this.symbolOf(node.name);
    return ts.isIdentifier(node) ? this.symbolOf(node) : undefined;
  }

  // ---- Symbols and provenance ------------------------------------------------------------------

  /**
   * The one symbol for whatever a name stands for, so that symbols can be compared: followed through imports,
   * `require`, re-exports and shorthand properties as far as the audited files go.
   */
  symbolOf(node: ts.Node): ts.Symbol | undefined {
    // The checker starts over each time for a name that it cannot resolve, like the members of an uninstalled package's types.
    if (!this.symbols.has(node)) {
      try {
        this.symbols.set(node, this.resolve(node));
      } catch (error) {
        // The checker can recurse through inferred types before returning a symbol.
        if (!(error instanceof RangeError)) throw error;
        this.limit(node);
        this.symbols.set(node, undefined);
      }
    }
    return this.symbols.get(node);
  }

  private resolve(node: ts.Node): ts.Symbol | undefined {
    let symbol = this.checker.getSymbolAtLocation(node);
    for (let hops = 0; symbol; hops++) {
      if (hops >= MAX_DEPTH) {
        this.limit(node);
        return undefined;
      }
      const next = this.nextSymbol(symbol);
      if (!next || next === symbol || this.checker.isUnknownSymbol(next)) break;
      symbol = next;
    }
    return symbol && this.checker.getExportSymbolOfSymbol(symbol);
  }

  private nextSymbol(symbol: ts.Symbol): ts.Symbol | undefined {
    if (symbol.flags & ts.SymbolFlags.Alias) return this.checker.getImmediateAliasedSymbol(symbol);
    const declaration = symbol.declarations?.[0];
    if (declaration && ts.isShorthandPropertyAssignment(declaration)) return this.checker.getShorthandAssignmentValueSymbol(declaration);
    // The checker copies the members of a class or object for each use of its type.
    return declaration && symbol.flags & ts.SymbolFlags.Transient ? symbolDeclaredBy(declaration) : undefined;
  }

  originOf(node: ts.Node): Origin {
    if (this.originDepth >= MAX_DEPTH) {
      this.limit(node);
      return { module: undefined, local: true, path: [] };
    }
    this.originDepth++;
    try {
      return this.originOfNode(node);
    } finally {
      this.originDepth--;
    }
  }

  private originOfNode(node: ts.Node): Origin {
    if (ts.isExpression(node)) node = unwrap(node);

    if (ts.isIdentifier(node)) return this.originOfSymbol(this.symbolOf(node), node.text);

    if (ts.isPropertyAccessExpression(node) || ts.isQualifiedName(node)) {
      const [owner, name] = ts.isQualifiedName(node) ? [node.left, node.right] : [node.expression, node.name];
      const symbol = this.symbolOf(name);
      if (symbol) return this.originOfSymbol(symbol, name.text);
      const base = this.originOf(owner);
      return { module: base.module, local: false, path: [...base.path, name.text] };
    }

    const key = ts.isElementAccessExpression(node) ? memberKey(node) : undefined;
    if (key !== undefined && ts.isElementAccessExpression(node)) {
      const symbol = this.symbolOf(unwrap(node.argumentExpression));
      if (symbol) return this.originOfSymbol(symbol, key);
      const base = this.originOf(node.expression);
      return { module: base.module, local: false, path: [...base.path, key] };
    }

    const required = requiredModule(node);
    if (required !== undefined) return { module: required, local: false, path: [] };
    return { module: undefined, local: false, path: ts.isCallExpression(node) ? [...this.originOf(node.expression).path] : [] };
  }

  private originOfSymbol(symbol: ts.Symbol | undefined, name: string): Origin {
    const declaration = symbol?.declarations?.[0];
    if (!symbol || !declaration) return { module: undefined, local: false, path: [name] };

    if (isAliasDeclaration(declaration)) {
      const module = moduleSpecifierOf(declaration);
      if (ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration)) {
        return { module, local: false, path: [(declaration.propertyName ?? declaration.name).text] };
      }
      return { module, local: false, path: [] }; // namespace and default imports
    }

    if (this.active.has(symbol)) return this.cut({ module: undefined, local: true, path: [name] });
    this.active.add(symbol);
    try {
      if (ts.isVariableDeclaration(declaration) && declaration.initializer && isNameChain(declaration.initializer)) {
        return this.originOf(declaration.initializer);
      }
      if (ts.isBindingElement(declaration)) {
        const { root, path } = bindingPath(declaration);
        const initializer = ts.isVariableDeclaration(root) ? root.initializer : undefined;
        if (initializer && isNameChain(initializer)) {
          const base = this.originOf(initializer);
          return { ...base, path: [...base.path, ...path] };
        }
      }
    } finally {
      this.active.delete(symbol);
    }
    return { module: undefined, local: true, path: [name] };
  }

  /** Every use of a symbol across the audited files, declarations excluded. */
  referencesTo(symbol: ts.Symbol): ts.Identifier[] {
    const scope = localScope(symbol);
    return this.namesOf(symbol)
      .flatMap((name) => this.identifiers.get(name) ?? [])
      .filter(
        (identifier) =>
          (!scope || isWithin(identifier, scope)) &&
          !isDeclarationName(identifier) &&
          !isAliasDeclaration(identifier.parent) &&
          this.symbolOf(identifier) === symbol,
      );
  }

  /** The names a symbol goes by: its own, and those it is imported or exported as. */
  private namesOf(symbol: ts.Symbol): string[] {
    if (!this.aliases) {
      this.aliases = new Map();
      for (const name of this.importedNames) append(this.aliases, this.symbolOf(name), name.text);
    }
    const declared = symbol.declarations?.[0] && ts.getNameOfDeclaration(symbol.declarations[0]);
    const own = declared && ts.isIdentifier(declared) ? declared.text : symbol.name; // not "default"
    return [...new Set([own, ...(this.aliases.get(symbol) ?? [])])];
  }

  /** The audited function a call or reference leads to, if there is one. */
  functionAt(callee: ts.Expression): FunctionNode | undefined {
    callee = unwrap(callee);
    if (isFunction(callee)) return callee;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    const declaration = this.symbolOf(name)?.declarations?.find((candidate) => bodyOwner(candidate));
    return declaration && bodyOwner(declaration);
  }

  /** The calls to a function, or the `new` expressions that run a constructor. */
  callsTo(fn: FunctionNode): (ts.CallExpression | ts.NewExpression)[] {
    const isCall = ts.isConstructorDeclaration(fn) ? ts.isNewExpression : ts.isCallExpression;
    const symbol = this.symbolOfFunction(fn);
    if (!symbol) return [];
    return this.referencesTo(symbol).flatMap((reference) => {
      const callee = ts.isPropertyAccessExpression(reference.parent) && reference.parent.name === reference ? reference.parent : reference;
      return isCall(callee.parent) && callee.parent.expression === callee ? [callee.parent] : [];
    });
  }

  /** What the rest of the code calls a function by, which for `exports.build = function () {}` is not its own name. */
  private symbolOfFunction(fn: FunctionNode): ts.Symbol | undefined {
    if (ts.isConstructorDeclaration(fn)) return symbolDeclaredBy(fn.parent);
    const { parent } = outermost(fn);
    if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind)) {
      const target = unwrap(parent.left);
      return symbolDeclaredBy(parent) ?? this.symbolOf(ts.isPropertyAccessExpression(target) ? target.name : target);
    }
    const isNamedByParent =
      ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isExportAssignment(parent);
    return symbolDeclaredBy(isNamedByParent ? parent : fn);
  }

  /** The types in a declaration's annotation (or JSDoc), looking through unions and `Promise`. */
  private declaredTypes(symbol: ts.Symbol | undefined): Origin[] {
    const declaration = symbol?.declarations?.[0];
    if (!declaration) return [];
    const annotation = (declaration as { type?: ts.TypeNode }).type ?? ts.getJSDocType(declaration);
    return annotation ? this.typeOrigins(annotation) : [];
  }

  private typeOrigins(type: ts.TypeNode): Origin[] {
    if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) return type.types.flatMap((member) => this.typeOrigins(member));
    if (ts.isParenthesizedTypeNode(type)) return this.typeOrigins(type.type);
    if (!ts.isTypeReferenceNode(type)) return [];
    const origin = this.originOf(type.typeName);
    return origin.path.at(-1) === 'Promise' ? (type.typeArguments ?? []).flatMap((argument) => this.typeOrigins(argument)) : [origin];
  }

  /** Whether something is declared as web3.js's `NonceAccount`; other programs have types of that name. */
  private isDeclaredNonceAccount(symbol: ts.Symbol): boolean {
    return this.declaredTypes(symbol).some(
      (origin) => this.compatible(origin, /^NonceAccount$/),
    );
  }

  /** Explicit foreign declarations take precedence over suggestive local names. */
  private compatible(origin: Origin, type: RegExp): boolean {
    return !origin.local && type.test(origin.path.at(-1) ?? '') &&
      (!origin.module || origin.module.startsWith('.') || SOLANA_MODULE.test(origin.module));
  }

  private isReceiver(receiver: ts.Expression, type: RegExp, fallback: RegExp): boolean {
    let node = unwrap(receiver);
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      if (ts.isNewExpression(node)) return this.compatible(this.originOf(node.expression), type);
      const name = ts.isPropertyAccessExpression(node) ? node.name : node;
      if (!ts.isIdentifier(name)) return false;
      const symbol = this.symbolOf(name);
      const types = this.declaredTypes(symbol);
      if (types.length) return types.some((origin) => this.compatible(origin, type));
      const decl = symbol?.valueDeclaration;
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
        const init = unwrap(decl.initializer);
        if (ts.isObjectLiteralExpression(init)) return false;
        if (ts.isNewExpression(init) || ts.isIdentifier(init)) {
          node = init;
          continue;
        }
        if (ts.isCallExpression(init)) {
          const { module } = this.originOf(init.expression);
          if (module && !module.startsWith('.') && !SOLANA_MODULE.test(module)) return false;
        }
      }
      return hasWord(name.text, fallback);
    }
    this.limit(receiver);
    return false;
  }

  isTransaction(receiver: ts.Expression): boolean {
    return this.isReceiver(receiver, /^(Versioned)?Transaction$/, /^(tx|txn|transaction)$/);
  }

  private isConnection(receiver: ts.Expression, call: ts.CallExpression): boolean {
    if (!call.arguments.length) return false;
    const type = /^Connection$/;
    const name = this.apiOf(call) === 'getNonceAndContext' ? /^(conn(ection)?|rpc)$/ : /^conn(ection)?$/;
    if (ts.isCallExpression(receiver)) return this.usesSolana(call.getSourceFile()) && hasWord(this.apiOf(receiver) ?? '', name);
    if (!this.isReceiver(receiver, type, name)) return false;
    // JavaScript helpers often receive an untyped connection through a local import.
    return this.usesSolana(call.getSourceFile()) || this.isNonceValueUsed(call, true) ||
      this.declaredTypes(this.variableAt(receiver)).some((origin) => this.compatible(origin, type));
  }

  /** What a class of the audited files extends. */
  baseClassOf(constructor: ts.Expression): ts.Expression | undefined {
    const declaration = this.symbolOf(unwrap(constructor))?.valueDeclaration;
    if (!declaration || !ts.isClassDeclaration(declaration)) return undefined;
    return declaration.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  }

  /** The name exported by the SDK, including renamed imports and re-exports. */
  apiOf(call: ts.CallExpression | ts.NewExpression): string | undefined {
    const name = calleeName(call);
    if (!name) return undefined;
    const origin = this.originOf(call.expression);
    return origin.local ? name : origin.path.at(-1) ?? name;
  }

  /** The RPC or client function that fetches a nonce account, if this call is one. */
  nonceFetch(call: ts.CallExpression): string | undefined {
    const name = this.apiOf(call);
    if (name === undefined) return undefined;
    if (name === 'getNonce' || name === 'getNonceAndContext') {
      const callee = unwrap(call.expression);
      if (!(ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) || this.originOf(callee).local) return undefined;
      return this.isConnection(callee.expression, call) ? name : undefined;
    }
    if (KIT_FETCHES.has(name)) return this.isSystemClient(call.expression) ? name : undefined;
    if (!name.startsWith('fetch')) return undefined;
    // Kit's client plugin: `client.system.accounts.nonce.fetch(address)`.
    const { path } = this.originOf(call.expression);
    return /(^|\.)system\.accounts\.nonce\.fetch(All)?(Maybe)?$/.test(path.join('.')) ? path.slice(-2).join('.') : undefined;
  }

  /** Other programs, including the SIMD's suggested replacements, generate clients with the same names. */
  isSystemClient(callee: ts.Expression): boolean {
    const { module, path, local } = this.originOf(callee);
    if (local) return false;
    return SYSTEM_PROGRAM_CLIENT.test(module ?? '') || module === '@solana/kit' || hasWord(path.at(-2) ?? '', /^system(program)?$/);
  }

  // ---- Values ----------------------------------------------------------------------------------

  /** Possible values of an expression. Never empty for something unresolvable: that yields `unknown`. */
  evaluate(expression: ts.Expression): Shape[] {
    const node = unwrap(expression);
    if (this.active.has(node) || this.isExhausted(node)) return this.cut([]);
    this.active.add(node);
    this.depth++;
    try {
      return this.evaluateNode(node);
    } finally {
      this.depth--;
      this.active.delete(node);
    }
  }

  /**
   * Answers a question about a variable once. An answer that was cut short depends on where the question came
   * from, so it is only kept if the question used up most of the steps by itself.
   *
   * @returns nothing while the same question is being answered
   */
  private remember<T extends object>(answers: Map<object, T>, question: object, answer: () => T): T | undefined {
    const known = answers.get(question);
    if (known) return known;
    if (this.active.has(question)) return this.cut(undefined);
    const { cuts, steps } = this;
    this.active.add(question);
    try {
      const found = answer();
      if (this.cuts === cuts || this.steps - steps > MAX_STEPS / 2) answers.set(question, found);
      return found;
    } finally {
      this.active.delete(question);
    }
  }

  /** Notes that an evaluation stops early: at a limit, or at something that is being evaluated already. */
  private cut<T>(result: T): T {
    this.cuts++;
    return result;
  }

  private isExhausted(node: ts.Node): boolean {
    if (this.depth === 0) this.steps = 0;
    if (this.depth < MAX_DEPTH && this.steps++ < MAX_STEPS) return false;
    this.limit(node);
    return true;
  }

  /** The distinct alternatives, resolved ones first. */
  private distinct(shapes: Shape[], at: ts.Node): Shape[] {
    const unique = new Map<string, Shape>();
    for (const shape of shapes) {
      const key = this.keyOf(shape);
      if (!unique.has(key)) unique.set(key, shape);
    }
    const found = [...unique.values()];
    // A nonce can be among those left out.
    if (found.length > MAX_SHAPES) this.limit(at);
    return [...found.filter(isKnown), ...found.filter((shape) => !isKnown(shape))].slice(0, MAX_SHAPES);
  }

  /** The same for shapes that say the same: many statements can store one value. */
  private keyOf(shape: Shape): string {
    const id = (object: object | undefined): number => {
      if (!object) return -1;
      const known = this.ids.get(object) ?? this.ids.size;
      this.ids.set(object, known);
      return known;
    };
    switch (shape.kind) {
      case 'hash':
        return `hash ${shape.flags} ${id(shape.source)}`;
      case 'blockhashInfo':
      case 'replacement':
        return shape.kind;
      case 'instance':
      case 'object':
      case 'array':
        return `${shape.kind} ${id(shape.node)}`;
      case 'list':
        return `list ${id(shape.elements)}`;
      case 'unknown':
        return JSON.stringify([shape.hints, id(shape.param?.declaration), shape.param?.path]);
      default:
        return `${shape.kind} ${id(shape.source)}`;
    }
  }

  private evaluateNode(node: ts.Expression): Shape[] {
    if (ts.isStringLiteralLike(node)) {
      const isPlaceholder = /^1+$/.test(node.text); // the all-zero hash, filled in before signing
      return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(node.text) && !isPlaceholder ? [{ kind: 'hash', flags: LITERAL }] : [];
    }
    if (ts.isObjectLiteralExpression(node)) return [{ kind: 'object', node }];
    if (ts.isArrayLiteralExpression(node)) return [{ kind: 'array', node }];
    if (ts.isConditionalExpression(node)) return [...this.evaluate(node.whenTrue), ...this.evaluate(node.whenFalse)];
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken) {
        return [...this.evaluate(node.left), ...this.evaluate(node.right)];
      }
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken || isAssignment(operator)) return this.evaluate(node.right);
      return [];
    }
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined') return [];
      const symbol = this.symbolOf(node);
      const writes = symbol && this.writes.get(symbol);
      if (symbol && writes?.length) {
        const { values, replaces } = this.reaching(writes, node);
        if (replaces) return this.distinct(values.flatMap((value) => this.evaluate(value)), node);
        if (values.length !== writes.length) return this.distinct([
          ...(symbol.declarations ?? []).flatMap((decl) => this.evaluateDeclaration(decl, symbol)),
          ...values.flatMap((value) => this.evaluate(value)),
        ], node);
      }
      return this.evaluateSymbol(symbol, node.text);
    }
    if (ts.isPropertyAccessExpression(node)) return this.evaluateMember(node.expression, node.name.text, this.symbolOf(node.name));
    if (ts.isElementAccessExpression(node)) {
      const key = unwrap(node.argumentExpression);
      if (ts.isStringLiteralLike(key)) return this.evaluateMember(node.expression, key.text, undefined);
      return this.follow(this.evaluate(node.expression), [ts.isNumericLiteral(key) ? key.text : ANY]);
    }
    if (ts.isNewExpression(node)) {
      const declaration = this.symbolOf(node.expression)?.valueDeclaration;
      if (declaration && ts.isClassDeclaration(declaration)) return [{ kind: 'instance', node, declaration }];
      if (REPLACEMENT_MODULE.test(this.originOf(node.expression).module ?? '')) return [{ kind: 'replacement' }];
    }
    if (ts.isCallExpression(node)) return this.evaluateCall(node);
    return [];
  }

  private evaluateMember(owner: ts.Expression, name: string, symbol: ts.Symbol | undefined): Shape[] {
    const { values, replaces } = this.reaching(this.assignedTo(owner, name), owner);
    const assigned = values.flatMap((value) => this.evaluate(value));
    if (replaces) return this.distinct(assigned, owner);
    const owners = this.evaluate(owner);
    const shapes = [...owners.flatMap((shape) => this.member(shape, name)), ...assigned];
    if (owners.some((shape) => shape.kind === 'object' || shape.kind === 'instance' ||
        (shape.kind === 'unknown' && shape.param)) || shapes.some(isKnown)) return shapes;
    // A class property or interface member: look at what gets assigned to it anywhere.
    const declared = symbol ? this.evaluateSymbol(symbol, name) : [];
    if (declared.some(isKnown)) return declared;
    if (shapes.length > 0) return shapes;
    const hints = [...this.originOf(owner).path, name];
    if (declared.length === 0) return [{ kind: 'unknown', hints }];
    return declared.map((shape) => (shape.kind === 'unknown' ? { ...shape, hints: [...hints, ...shape.hints] } : shape));
  }

  /** What is assigned to a property of this one object: `draft.hash = …`. */
  private assignedTo(owner: ts.Expression, name: string): ts.Expression[] {
    const [variable, path] = this.address(owner, name);
    return (variable && this.memberWrites.get(variable)?.get(path)) ?? [];
  }

  /** Only a plain assignment in an enclosing block kills the preceding alternatives. */
  private reaching(writes: ts.Expression[], read: ts.Node): { values: ts.Expression[]; replaces: boolean } {
    const values: ts.Expression[] = [];
    let replaces = false;
    for (const value of writes) {
      const assignment = value.parent;
      if (value.getSourceFile() === read.getSourceFile() && enclosingFunction(value) === enclosingFunction(read)) {
        if (value.end > read.pos) continue;
        if (ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isExpressionStatement(assignment.parent) && isWithin(read, assignment.parent.parent)) {
          values.length = 0;
          replaces = true;
        }
      }
      values.push(value);
    }
    return { values, replaces };
  }

  private evaluateAssigned(owner: ts.Expression, name: string): Shape[] {
    const values = this.assignedTo(owner, name);
    if (values.length === 0) return [];
    return this.remember(this.known, values, () => this.distinct(values.flatMap((value) => this.evaluate(value)), owner)) ?? [];
  }

  private follow(shapes: Shape[], path: readonly string[]): Shape[] {
    return path.reduce((current, step) => current.flatMap((shape) => this.member(shape, step)), shapes);
  }

  private member(shape: Shape, name: string): Shape[] {
    switch (shape.kind) {
      case 'replacement':
        return [shape];
      case 'nonceAccount':
        if (name === 'nonce') return [{ kind: 'hash', flags: NONCE, source: shape.source }];
        break;
      case 'nonceResponse':
        if (name === 'value') return [{ kind: 'nonceAccount', source: shape.source }];
        break;
      case 'kitNonceAccount':
        if (name === 'data') return [{ kind: 'kitNonceData', source: shape.source }];
        break;
      case 'kitNonceData':
        if (name === 'blockhash') return [{ kind: 'hash', flags: NONCE, source: shape.source }];
        break;
      case 'blockhashInfo':
        if (name === 'blockhash') return [{ kind: 'hash', flags: RECENT }];
        if (name === 'value') return [shape];
        break;
      case 'instance': {
        const ctor = shape.declaration.members.find(ts.isConstructorDeclaration);
        const params = ctor?.parameters ?? [];
        let index = params.findIndex((param) => param.name.getText() === name && !!param.modifiers?.length);
        for (const statement of ctor?.body?.statements ?? []) {
          if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
          const { left, right } = statement.expression;
          if (ts.isPropertyAccessExpression(left) && left.expression.kind === ts.SyntaxKind.ThisKeyword && left.name.text === name) {
            index = params.findIndex((param) => param.name.getText() === right.getText());
            if (index < 0) return this.evaluate(right);
          }
        }
        const arg = shape.node.arguments?.[index] ?? params[index]?.initializer;
        if (arg) return this.evaluate(arg);
        const property = shape.declaration.members.find((field) => field.name && propertyName(field.name) === name);
        return property && ts.isPropertyDeclaration(property) && property.initializer ? this.evaluate(property.initializer) : [];
      }
      case 'object':
        if (name === ANY) return shape.node.properties.flatMap((property) => this.valueOfProperty(property)); // `{ … }[key]`
        return this.objectMember(shape.node, name);
      case 'array':
        return this.elementsOf(shape.node, name);
      case 'list':
        return isPosition(name) ? shape.elements : [];
      case 'unknown': {
        const param = shape.param && { declaration: shape.param.declaration, path: [...shape.param.path, name] };
        return [{ kind: 'unknown', hints: isPosition(name) ? shape.hints : [...shape.hints, name], ...(param && { param }) }];
      }
      case 'hash':
        break;
    }
    // A variable declared as `NonceAccount[]` is evaluated to its elements.
    return isPosition(name) ? [shape] : [];
  }

  private elementsOf(list: ts.ArrayLiteralExpression, position: string): Shape[] {
    if (this.active.has(list)) return this.cut([]); // `list = [...list, item]`
    this.active.add(list);
    try {
      const isKnown = position !== ANY && !list.elements.some(ts.isSpreadElement);
      const elements = isKnown ? list.elements.slice(Number(position), Number(position) + 1) : list.elements;
      return elements.flatMap((element) =>
        ts.isSpreadElement(element) ? this.follow(this.evaluate(element.expression), [ANY]) : this.evaluate(element),
      );
    } finally {
      this.active.delete(list);
    }
  }

  private valueOfProperty(property: ts.ObjectLiteralElementLike): Shape[] {
    const value = propertyValue(property);
    return value ? this.evaluate(value) : [];
  }

  private objectMember(object: ts.ObjectLiteralExpression, name: string): Shape[] {
    const property = findProperty(object, name);
    if (property) return this.valueOfProperty(property);
    if (this.active.has(object)) return this.cut([]); // `state = { ...state, done: true }`
    this.active.add(object);
    try {
      return object.properties.flatMap((candidate) =>
        ts.isSpreadAssignment(candidate) ? this.evaluate(candidate.expression).flatMap((shape) => this.member(shape, name)) : [],
      );
    } finally {
      this.active.delete(object);
    }
  }

  private evaluateSymbol(symbol: ts.Symbol | undefined, name: string): Shape[] {
    const { declarations } = symbol ?? {};
    if (!symbol || !declarations) return [{ kind: 'unknown', hints: [name] }];
    const shapes = this.remember(this.known, symbol, () => {
      const at = declarations[0]!;
      const added = this.distinct((this.additions.get(symbol) ?? []).flatMap((value) => this.evaluate(value)).filter(isKnown), at);
      return this.distinct([
        ...declarations.flatMap((declaration) => this.evaluateDeclaration(declaration, symbol)),
        ...(this.writes.get(symbol) ?? []).flatMap((value) => this.evaluate(value)),
        ...(added.length > 0 ? [{ kind: 'list', elements: added } as const] : []),
      ], at);
    });
    if (!shapes) return [];
    // `const nonceHash = await load()`: the variable's own name says what an opaque call returned.
    return shapes.length > 0 ? withHint(shapes, name) : [{ kind: 'unknown', hints: [name] }];
  }

  private evaluateDeclaration(declaration: ts.Declaration, symbol: ts.Symbol): Shape[] {
    if (ts.isBindingElement(declaration)) {
      const { root, path } = bindingPath(declaration);
      const shapes = this.follow(ts.isParameter(root) ? this.evaluateParameter(root, symbol) : this.evaluateVariable(root), path);
      return declaration.initializer ? [...shapes, ...this.evaluate(declaration.initializer)] : shapes;
    }
    if (ts.isParameter(declaration)) return this.evaluateParameter(declaration, symbol);
    if (ts.isGetAccessorDeclaration(declaration)) return returnsOf(declaration).flatMap((value) => this.evaluate(value));

    if (this.isReplacementType(symbol)) return [{ kind: 'replacement' }];
    const typed = this.isDeclaredNonceAccount(symbol) ? [{ kind: 'nonceAccount', source: declaration } as const] : [];
    if (ts.isVariableDeclaration(declaration)) return [...this.evaluateVariable(declaration), ...typed];
    const initializer = (declaration as { initializer?: ts.Expression }).initializer;
    return initializer ? [...this.evaluate(initializer), ...typed] : typed;
  }

  private evaluateVariable({ initializer, parent }: ts.VariableDeclaration): Shape[] {
    if (initializer) return this.evaluate(initializer);
    return ts.isForOfStatement(parent.parent) ? this.follow(this.evaluate(parent.parent.expression), [ANY]) : [];
  }

  private evaluateParameter(declaration: ts.ParameterDeclaration, symbol: ts.Symbol): Shape[] {
    if (this.isReplacementType(symbol)) return [{ kind: 'replacement' }];
    if (this.isDeclaredNonceAccount(symbol)) return [{ kind: 'nonceAccount', source: declaration }];
    const received = this.evaluateCallbackInput(declaration);
    if (received.length > 0) return received;
    const hints = ts.isIdentifier(declaration.name) ? [declaration.name.text] : [];
    const shapes: Shape[] = [{ kind: 'unknown', hints, param: { declaration, path: [] } }];
    if (declaration.initializer) shapes.push(...this.evaluate(declaration.initializer));
    return shapes;
  }

  /** What the first parameter of a callback receives: an element in `list.map(…)`, the result in `promise.then(…)`. */
  private evaluateCallbackInput(declaration: ts.ParameterDeclaration): Shape[] {
    const callback = outermost(declaration.parent);
    const call = callback.parent;
    if (!ts.isCallExpression(call) || call.arguments[0] !== callback || declaration.parent.parameters[0] !== declaration) return [];
    const callee = unwrap(call.expression);
    return ts.isPropertyAccessExpression(callee) ? this.callbackInput(callee) : [];
  }

  private callbackInput({ expression, name }: ts.PropertyAccessExpression): Shape[] {
    if (name.text === 'then') return this.evaluate(expression);
    return CALLBACK_METHODS.has(name.text) ? this.follow(this.evaluate(expression), [ANY]) : [];
  }

  private evaluateCall(call: ts.CallExpression): Shape[] {
    const callee = unwrap(call.expression);
    const name = this.apiOf(call);
    const first = call.arguments[0];

    if (REPLACEMENT_MODULE.test(this.originOf(callee).module ?? '')) return [{ kind: 'replacement' }];
    const fetch = this.nonceFetch(call);
    if (fetch === 'getNonceAndContext') return [{ kind: 'nonceResponse', source: call }];
    if (fetch === 'getNonce') return [{ kind: 'nonceAccount', source: call }];
    if (fetch) {
      const account: Shape = { kind: 'kitNonceAccount', source: call };
      return [/^(nonce\.)?fetchAll/.test(fetch) ? { kind: 'list', elements: [account] } : account];
    }

    if (name !== undefined && BLOCKHASH_CALLS.has(name)) return [{ kind: 'blockhashInfo' }];
    if (name === 'fromAccountData' && ts.isPropertyAccessExpression(callee) && this.originOf(callee.expression).path.at(-1) === 'NonceAccount') {
      return [{ kind: 'nonceAccount', source: call }];
    }
    if (name === 'decode' && ts.isPropertyAccessExpression(callee) && ts.isCallExpression(callee.expression) &&
        this.apiOf(callee.expression) === 'getNonceDecoder' && this.isSystemClient(callee.expression.expression)) {
      return [{ kind: 'kitNonceData', source: call }];
    }
    if (name === 'decodeNonce' && this.isSystemClient(callee)) return [{ kind: 'kitNonceAccount', source: call }];
    if (name === 'all' && first) return this.evaluate(first); // Promise.all([...])

    const fn = this.functionAt(callee);
    if (fn) {
      const shapes = this.evaluateReturn(fn, (index) => {
        const argument = call.arguments[index];
        return argument && !ts.isSpreadElement(argument) ? this.evaluate(argument) : [];
      });
      if (!name) return shapes;
      return shapes.length > 0 ? withHint(shapes, name) : [{ kind: 'unknown', hints: [name] }];
    }

    if (name !== undefined && ts.isPropertyAccessExpression(callee)) {
      if (TRANSPARENT_METHODS.has(name)) return this.evaluate(callee.expression);
      if (ELEMENT_METHODS.has(name)) return this.follow(this.evaluate(callee.expression), [ANY]);
      if (SUBLIST_METHODS.has(name)) {
        const isStatic = first && /^(Object|Array)$/.test(callee.expression.getText()); // `Object.values(pool)`
        return this.evaluate(isStatic ? first : callee.expression).map((shape) =>
          shape.kind === 'array' || shape.kind === 'object' ? { kind: 'list', elements: this.member(shape, ANY) } : shape,
        );
      }
      if (name === 'flat') return [{ kind: 'list', elements: this.follow(this.evaluate(callee.expression), [ANY, ANY]) }];
      const callback = first && /^(map|flatMap|then)$/.test(name) ? this.functionAt(first) : undefined;
      if (callback) {
        const returned = this.evaluateReturn(callback, (index) => (index === 0 ? this.callbackInput(callee) : []));
        if (name === 'then') return returned;
        return [{ kind: 'list', elements: name === 'flatMap' ? this.follow(returned, [ANY]) : returned }];
      }
    }
    if (name !== undefined && TRANSPARENT_FUNCTIONS.has(name) && first) return this.evaluate(first);
    return [{ kind: 'unknown', hints: this.originOf(callee).path }];
  }

  /** What a function returns when its parameters have the given values. */
  private evaluateReturn(fn: FunctionNode, input: (index: number) => Shape[]): Shape[] {
    if (this.active.has(fn)) return this.cut([]);
    this.active.add(fn);
    try {
      return returnsOf(fn)
        .flatMap((value) => this.evaluate(value))
        .flatMap((shape) => {
          const index = shape.kind === 'unknown' && shape.param ? fn.parameters.indexOf(shape.param.declaration) : -1;
          return shape.kind === 'unknown' && shape.param && index >= 0 ? this.follow(input(index), shape.param.path) : [shape];
        });
    } finally {
      this.active.delete(fn);
    }
  }

  // ---- Lifetimes -------------------------------------------------------------------------------

  /** The expressions a variable or property is initialized with or assigned. */
  valuesOf(expression: ts.Expression): ts.Expression[] {
    const node = unwrap(expression);
    const assigned = ts.isPropertyAccessExpression(node) ? this.assignedTo(node.expression, node.name.text) : [];
    if (assigned.length > 0) return assigned;
    const name = ts.isPropertyAccessExpression(node) ? node.name : node;
    const symbol = ts.isIdentifier(name) ? this.symbolOf(name) : undefined;
    const initializers = (symbol?.declarations ?? []).flatMap((declaration) =>
      ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration) ? (declaration.initializer ?? []) : [],
    );
    return symbol ? [...initializers, ...(this.writes.get(symbol) ?? [])] : [];
  }

  /** A later unconditional hash assignment before the transaction is signed or handed off. */
  private replacedBeforeUse(value: ts.Expression): boolean {
    const parent = outermost(value).parent;
    let owner: ts.Symbol | undefined;
    let field: string | undefined;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = unwrap(parent.left);
      field = memberKey(target);
      if (!field || !LIFETIME_FIELDS.includes(field) || !(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))) return false;
      [owner, field] = this.address(target.expression, field);
    } else if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
      const ctor = outermost(parent.parent).parent;
      if (!ts.isNewExpression(ctor) || !/^(TransactionMessage|Transaction)$/.test(this.apiOf(ctor) ?? '')) return false;
      const decl = outermost(ctor).parent;
      if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return false;
      owner = this.symbolOf(decl.name);
      field = 'recentBlockhash';
    }
    if (!owner || !field) return false;
    const writes = this.memberWrites.get(owner)?.get(field);
    const next = writes?.find((write) => write.pos > value.end);
    if (!next || !ts.isBinaryExpression(next.parent) || next.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isExpressionStatement(next.parent.parent) || !isWithin(value, next.parent.parent.parent) ||
        enclosingFunction(next) !== enclosingFunction(value)) return false;
    // Preserve distinct builds of the same transaction. Only a proven recent
    // replacement can clear a previously established durable lifetime.
    const shapes = this.evaluate(next);
    if (!shapes.length || !shapes.every((shape) => shape.kind === 'hash' && shape.flags === RECENT)) return false;
    const stop = next.parent.pos;
    return !this.referencesTo(owner).some((ref) => ref.pos > value.end && ref.pos < stop &&
      !(ts.isPropertyAccessExpression(ref.parent) && ref.parent.name.text === 'add'));
  }

  /**
   * What an expression means when it is used as a transaction's blockhash.
   *
   * Only a blockhash fits in that slot, so a value called "nonce" there is a durable nonce. Except next to
   * a replacement program: its own nonce goes into the message that is signed offline and verified onchain.
   *
   * @param path where the blockhash is, if the expression is an object or a list
   * @param storedOnly whether to disregard what a value is called, see `ParameterPath`
   */
  asBlockhash(expression: ts.Expression, path: readonly string[] = [], storedOnly = false): Lifetime & { params: ParameterPath[] } {
    const lifetime = { flags: 0, sources: [] as ts.Node[], params: [] as ParameterPath[] };
    if (!path.length && this.replacedBeforeUse(expression)) return lifetime;
    const [name, ...rest] = path;
    const assigned = name === undefined ? [] : this.assignedTo(expression, path.join('.'));
    const { values, replaces } = this.reaching(assigned, expression);
    const possible = replaces ? [] : this.follow(this.evaluate(expression), path);
    possible.push(...values.flatMap((value) => this.evaluate(value)));
    if (name && rest.length && !replaces) possible.push(...this.follow(this.evaluateAssigned(expression, name), rest));
    for (const shape of possible) {
      if (shape.kind === 'hash') {
        lifetime.flags |= shape.flags;
        if (shape.source) lifetime.sources.push(shape.source);
      } else if (shape.kind === 'unknown') {
        // In `hashOrNonce.recentBlockhash` the last name says which of the two it is.
        const named = shape.hints.some(mentionsNonce) && !hasWord(shape.hints.at(-1)!, /^recent$/);
        const builder = shape.param?.declaration.parent;
        const isExecutionNonce = builder && this.executionBuilders.has(builder) && !this.systemBuilders.has(builder) &&
          shape.hints.some((hint) => /^(expectedNonce|nonce)$/i.test(hint)) &&
          !shape.hints.some((hint) => /durable|system/i.test(hint));
        if (isExecutionNonce || storedOnly) {
          // A caller can still pass the nonce of a System account.
          if (shape.param) lifetime.params.push({ ...shape.param, storedOnly: true });
          continue;
        }
        if (named) lifetime.flags |= NONCE;
        else if (shape.hints.some((hint) => /^(fresh|recent)_?block_?hash$/i.test(hint) || hasWord(hint, /^latest$/))) lifetime.flags |= RECENT;
        else if (shape.param) lifetime.params.push(shape.param);
      }
    }
    return lifetime;
  }

  /** Whether a value was read from a nonce account, as opposed to being called a nonce. */
  isStoredNonce(expression: ts.Expression): boolean {
    return this.evaluate(expression).some((shape) => shape.kind === 'hash' && (shape.flags & NONCE) !== 0);
  }

  /** Whether a value is a nonce, judging by where it was read or, failing that, by what it is called. */
  private isNonceValue(expression: ts.Expression): boolean {
    if (this.isStoredNonce(expression)) return true;
    return this.evaluate(expression).some((shape) => shape.kind === 'unknown' && namesNonceValue(shape.hints));
  }

  /** Check the actual Kit message being extended, including the earlier stages of a pipe. */
  private hasInstructions(message: ts.Expression | undefined, depth = 0): boolean {
    if (!message) return false;
    if (depth >= MAX_DEPTH) {
      this.limit(message);
      return false;
    }
    const node = unwrap(message);
    if (ts.isIdentifier(node)) {
      const decl = this.symbolOf(node)?.valueDeclaration;
      return !!decl && ts.isVariableDeclaration(decl) && this.hasInstructions(decl.initializer, depth + 1);
    }
    if (ts.isArrowFunction(node)) return returnsOf(node).some((ret) => this.hasInstructions(ret, depth + 1));
    if (ts.isObjectLiteralExpression(node)) {
      const field = findProperty(node, 'instructions');
      const list = field && propertyValue(field);
      return !!list && ts.isArrayLiteralExpression(list) && list.elements.length > 0;
    }
    if (!ts.isCallExpression(node)) return false;
    const name = this.apiOf(node) ?? '';
    if (/^(append|prepend)TransactionMessageInstructions?$/.test(name)) {
      const instructions = node.arguments[0];
      if (instructions && (!ts.isArrayLiteralExpression(instructions) || instructions.elements.length)) return true;
    }
    if (name === 'setTransactionMessageLifetimeUsingDurableNonce') return true;
    return RETURNS_LAST_ARGUMENT.test(name) && this.hasInstructions(node.arguments.at(-1), depth + 1);
  }

  /** Whether a variable only ever ends up in log lines and assertions. */
  isOnlyInspected(name: ts.Identifier): boolean {
    const symbol = this.symbolOf(name);
    return symbol !== undefined && this.referencesTo(symbol).every(isInspection);
  }

  /** Follow option bags and object spreads in JavaScript's last-write-wins order. */
  optionProperties(value: ts.Expression, name: string, seen = new Set<ts.Node>()): ts.ObjectLiteralElementLike[] {
    if (seen.has(value)) return [];
    if (seen.size >= MAX_DEPTH) {
      this.limit(value);
      return [];
    }
    seen.add(value);
    const node = unwrap(value);
    const shapes: Shape[] = ts.isObjectLiteralExpression(node) ? [{ kind: 'object', node }] : this.evaluate(node);
    return shapes.flatMap((shape) => {
      if (shape.kind !== 'object') return [];
      for (let i = shape.node.properties.length - 1; i >= 0; i--) {
        const field = shape.node.properties[i]!;
        if (ts.isSpreadAssignment(field)) {
          const nested = this.optionProperties(field.expression, name, seen);
          if (nested.length) return nested;
        } else if (field.name && propertyName(field.name) === name) return [field];
      }
      return [];
    });
  }

  /** nonceInfo supplies the actual bytes of the hash. A fresh RPC hash still works. */
  nonceInfoLifetime(value: ts.Expression): Lifetime {
    if (isNullish(value)) return none();
    const fields = this.optionProperties(value, 'nonce');
    if (!fields.length) return { flags: NONCE, sources: [] }; // an opaque NonceInformation
    return merge(...fields.map((field) => {
      const hash = propertyValue(field);
      return hash ? this.asBlockhash(hash) : none();
    }));
  }

  /** The lifetime of a transaction or message expression, including later writes to the same variable. */
  lifetimeOf(expression: ts.Expression): Lifetime {
    const node = unwrap(expression);
    if (this.active.has(node) || this.isExhausted(node)) return this.cut(none());
    this.active.add(node);
    this.depth++;
    try {
      return this.lifetimeOfNode(node);
    } finally {
      this.depth--;
      this.active.delete(node);
    }
  }

  private lifetimeOfNode(node: ts.Expression): Lifetime {
    if (ts.isObjectLiteralExpression(node)) return this.lifetimeOfOptions(node);
    if (ts.isConditionalExpression(node)) return merge(this.lifetimeOf(node.whenTrue), this.lifetimeOf(node.whenFalse));
    if (ts.isArrowFunction(node)) return merge(...returnsOf(node).map((value) => this.lifetimeOf(value)));

    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const args = node.arguments ?? [];
      const name = this.apiOf(node) ?? '';
      if (name === 'setTransactionMessageLifetimeUsingDurableNonce' || name === 'setTransactionLifetimeUsingDurableNonce') return { flags: NONCE, sources: [] };
      if (name === 'setTransactionMessageLifetimeUsingBlockhash') return args[0] ? this.lifetimeOfOptions(args[0]) : none();
      if (ts.isNewExpression(node) || name === 'compile') return args[0] ? this.lifetimeOfOptions(args[0]) : none();
      if (name === 'pipe') return merge(...args.map((argument) => this.lifetimeOf(argument)));
      if (RETURNS_LAST_ARGUMENT.test(name)) return args.length > 0 ? this.lifetimeOf(args[args.length - 1]!) : none();
      if (RETURNS_FIRST_ARGUMENT.test(name)) return args[0] ? this.lifetimeOf(args[0]) : none();
      const callee = unwrap(node.expression);
      if (RETURNS_RECEIVER.has(name) && ts.isPropertyAccessExpression(callee)) return this.lifetimeOf(callee.expression);
      const fn = this.functionAt(callee);
      return fn ? merge(...returnsOf(fn).map((value) => this.lifetimeOf(value))) : none();
    }

    if (ts.isPropertyAccessExpression(node) && node.name.text === 'message') return this.lifetimeOf(node.expression);
    const name = ts.isPropertyAccessExpression(node) ? node.name : node;
    const symbol = ts.isIdentifier(name) ? this.symbolOf(name) : undefined;
    return symbol ? this.lifetimeOfSymbol(symbol) : none();
  }

  private lifetimeOfSymbol(symbol: ts.Symbol): Lifetime {
    const lifetime = this.remember(this.lifetimes, symbol, () => {
      const initializers = (symbol.declarations ?? []).flatMap((declaration) => (declaration as { initializer?: ts.Expression }).initializer ?? []);
      const values = [...initializers, ...(this.writes.get(symbol) ?? [])];
      const members = this.memberWrites.get(symbol);
      const hashes = LIFETIME_FIELDS.flatMap((field) => [...(members?.get(field) ?? []), ...(members?.get('message.' + field) ?? [])]);
      const infos = members?.get('nonceInfo') ?? [];
      return merge(
        ...values.map((value) => this.lifetimeOf(value)),
        ...hashes.map((value) => this.asBlockhash(value)),
        ...infos.map((value) => this.nonceInfoLifetime(value)),
      );
    });
    return lifetime ?? none();
  }

  /** Lifetime set by constructor options, a compile() argument, or a blockhash lifetime object. */
  private lifetimeOfOptions(options: ts.Expression): Lifetime {
    const found: Lifetime[] = [];
    let isObject = false;
    for (const shape of this.evaluate(options)) {
      if (shape.kind === 'blockhashInfo') found.push({ flags: RECENT, sources: [] });
      if (shape.kind !== 'object') continue;
      isObject = true;
      const infos = this.optionProperties(shape.node, 'nonceInfo');
      for (const property of infos) {
        const value = propertyValue(property);
        if (value) found.push(this.nonceInfoLifetime(value));
      }
      if (infos.length) continue;
      for (const property of this.optionProperties(shape.node, 'lifetimeConstraint')) {
        const value = propertyValue(property);
        if (value && this.optionProperties(value, 'nonce').length) found.push(this.nonceInfoLifetime(value));
      }
      for (const name of [...LIFETIME_FIELDS, 'blockhash']) {
        for (const property of this.optionProperties(shape.node, name)) {
          const hash = propertyValue(property);
          if (hash) found.push(this.asBlockhash(hash));
        }
      }
    }
    // `new VersionedTransaction(message)`: the argument is a message rather than an options object.
    if (!isObject && found.length === 0) found.push(this.lifetimeOf(options));
    return merge(...found);
  }

  /**
   * Follows an instruction forward to the transactions that carry it.
   *
   * @returns their combined lifetime, and whether the instruction can be instruction 0 in any of them: that
   *   is only ruled out where something is seen to go in front of it, not where the trail is lost
   */
  carrierOf(instruction: ts.Expression): { lifetime: Lifetime; leads: boolean } {
    const found: Lifetime[] = [];
    let leads = false;
    const visited = new Set<ts.Node>();

    const follow = (value: ts.Node, first: boolean): void => {
      const node = outermost(value);
      if (!first || visited.has(node)) return;
      if (visited.size >= 256) return this.limit(node);
      visited.add(node);
      const parent = node.parent;

      if (ts.isArrayLiteralExpression(parent)) return follow(parent, first && this.canLead(parent.elements, node));
      if (ts.isSpreadElement(parent)) {
        const list = parent.parent;
        if (ts.isArrayLiteralExpression(list)) return follow(list, first && this.canLead(list.elements, parent));
        return follow(parent, first);
      }
      if (ts.isConditionalExpression(parent) && parent.condition !== node) return follow(parent, first);
      if (ts.isPropertyAccessExpression(parent)) return followMember(parent, first);

      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return followSymbol(this.symbolOf(parent.name), first);
      if (ts.isForOfStatement(parent) && parent.expression === node && ts.isVariableDeclarationList(parent.initializer)) {
        const { name } = parent.initializer.declarations[0]!;
        if (ts.isIdentifier(name)) return followSymbol(this.symbolOf(name), first);
      }
      if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind) && parent.right === node) {
        const target = unwrap(parent.left);
        return followSymbol(this.symbolOf(ts.isPropertyAccessExpression(target) ? target.name : target), first);
      }

      if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
        const object = parent.parent;
        const key = propertyName(parent.name);
        leads ||= first;
        const lifetime = key === 'nonceInstruction' ? this.nonceInfoLifetime(object) : this.lifetimeOfOptions(object);
        const draftHash = key === 'instructions' && findProperty(object, 'hash');
        const value = draftHash && propertyValue(draftHash);
        found.push(!lifetime.flags && value ? this.asBlockhash(value) : lifetime);
        return;
      }

      const fn = ts.isReturnStatement(parent) ? enclosingFunction(parent) : ts.isArrowFunction(parent) && parent.body === node ? parent : undefined;
      if (fn) {
        const calls = this.callsTo(fn as FunctionNode);
        for (const call of calls) follow(call, first);
        if (calls.length === 0) leads ||= first;
        return;
      }

      if (ts.isCallExpression(parent) && parent.expression !== node) return followArgument(parent, node, first);
      if (!ts.isExpressionStatement(parent) && !isInspection(node)) leads ||= first;
    };

    /** What is done with a list of instructions, or read from a single one. */
    const followMember = (access: ts.PropertyAccessExpression, first: boolean): void => {
      const call = access.parent;
      if (!ts.isCallExpression(call) || call.expression !== access) return; // `.length`, `.programId`
      const name = access.name.text;
      const argument = call.arguments[0] && unwrap(call.arguments[0]);
      if (/^(concat|filter|map|flatMap)$/.test(name)) follow(call, first);
      else if (name === 'slice') follow(call, first && (!argument || argument.getText() === '0'));
      else if (/^(forEach|reduce)$/.test(name) && argument) {
        const parameter = isFunction(argument) ? argument.parameters[name === 'reduce' ? 1 : 0] : undefined;
        if (parameter && ts.isIdentifier(parameter.name)) followSymbol(this.symbolOf(parameter.name), first);
        else leads ||= first;
      }
    };

    const followArgument = (call: ts.CallExpression, argument: ts.Node, first: boolean): void => {
      const callee = unwrap(call.expression);
      const name = this.apiOf(call) ?? '';
      if (/^decode/.test(name) || isInspection(argument)) return;
      const position = call.arguments.indexOf(argument as ts.Expression);
      const isFrontArgument = this.canLead(call.arguments, argument);
      if (ts.isPropertyAccessExpression(callee)) {
        const receiver = unwrap(callee.expression);
        if (name === 'push' || name === 'unshift' || name === 'splice' || name === 'concat') {
          if (name === 'concat') return follow(call, first && this.mayBeEmpty(receiver, call));
          const front = name === 'splice' ? call.arguments[0]?.getText() === '0' && position === 2
            : isFrontArgument && (name === 'unshift' || this.startsEmpty(receiver, call));
          // `tx.instructions.unshift(advance)`: the transaction says what its lifetime is.
          if (first && front && ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'instructions') {
            found.push(this.lifetimeOf(receiver.expression));
          }
          return followSymbol(this.listAt(receiver), first && front);
        }
        if (name === 'add') {
          if (!first || !isFrontArgument || !this.isFirstAdd(call, receiver)) return;
          leads = true;
          found.push(this.lifetimeOf(call));
          return this.followTransaction(call, found);
        }
      }
      if (/^(append|prepend)TransactionMessageInstructions?$/.test(name)) {
        const pipe = enclosingPipe(call);
        if (name.startsWith('append') && (this.hasInstructions(call.arguments[1]) ||
            pipe?.arguments.some((arg) => arg.end < call.pos && this.hasInstructions(arg)))) return;
        leads = true;
        found.push(this.lifetimeOf(pipe ?? call));
        return;
      }
      const fn = this.functionAt(callee);
      const parameter = fn?.parameters[position];
      if (parameter && ts.isIdentifier(parameter.name)) followSymbol(this.symbolOf(parameter.name), first);
      else if (first) {
        leads = true;
        const list = ts.isExpression(argument) && this.evaluate(argument).some((shape) => shape.kind === 'array');
        if (list && call.arguments.some((other) => other !== argument && this.isNonceValue(other))) found.push({ flags: NONCE, sources: [] });
      }
    };

    const followSymbol = (symbol: ts.Symbol | undefined, first: boolean): void => {
      if (!first) return;
      const references = symbol ? this.referencesTo(symbol) : [];
      if (references.length === 0) leads = true;
      // What is put in front of it later, through whichever name of the list.
      const list = references[0] && this.listAt(references[0]);
      const inFront = ((list && this.insertions.get(list)) ?? []).filter((call) =>
        isInsertion(call, true) && call.getSourceFile() === instruction.getSourceFile() && call.pos > instruction.end);
      for (const reference of references) {
        const isBehind = reference.getSourceFile() === instruction.getSourceFile() &&
          alwaysBefore(inFront.filter((call) => call.end <= reference.pos), reference, instruction);
        if (isBehind) continue;
        const access = ts.isPropertyAccessExpression(reference.parent) && reference.parent.name === reference ? reference.parent : reference;
        follow(access, first);
      }
    };

    follow(instruction, true);
    return { lifetime: merge(...found), leads };
  }

  /** `new Transaction().add(ix)` in a declaration, or passed straight to something that fills in a blockhash. */
  private followTransaction(transaction: ts.Expression, found: Lifetime[]): void {
    let node = outermost(transaction);
    // Up through `.add(a).add(b)`.
    while (ts.isPropertyAccessExpression(node.parent) && ts.isCallExpression(node.parent.parent)) node = outermost(node.parent.parent);

    const uses: ts.Node[] = [node];
    const root = chainRoot(transaction);
    const name = ts.isVariableDeclaration(node.parent) ? node.parent.name : ts.isPropertyAccessExpression(root) ? root.name : root;
    const symbol = ts.isIdentifier(name) ? this.symbolOf(name) : undefined;
    if (symbol) {
      found.push(this.lifetimeOfSymbol(symbol));
      uses.push(...this.referencesTo(symbol));
    }
    if (merge(...found).flags !== 0) return;
    const filledIn = uses.some((use) => {
      const { parent } = outermost(use);
      return ts.isCallExpression(parent) && FILLS_IN_BLOCKHASH.has(calleeName(parent) ?? '');
    });
    if (filledIn) found.push({ flags: RECENT, sources: [] });
  }

  /** Whether there may be nothing in a list yet when `call` adds to it. */
  private startsEmpty(list: ts.Expression, call: ts.CallExpression): boolean {
    if (ts.isIdentifier(list) && this.isFilledBefore(list, call)) return false;
    const lists = this.evaluate(list).filter((shape) => shape.kind === 'array');
    return lists.length === 0 || lists.some(({ node }) => this.mayBeEmpty(node, call));
  }

  private isFilledBefore(list: ts.Identifier, use: ts.Node): boolean {
    const symbol = this.listAt(list);
    const earlier = ((symbol && this.insertions.get(symbol)) ?? []).filter((call) => call.getSourceFile() === use.getSourceFile() && call.pos < use.pos);
    return alwaysBefore(earlier, use);
  }

  /** Whether an element can come first in a list because all those in front of it can be missing: `[...(limit ? [limit] : []), ix]`. */
  private canLead(elements: ts.NodeArray<ts.Expression>, element: ts.Node): boolean {
    const position = elements.indexOf(element as ts.Expression);
    return position >= 0 && elements.slice(0, position).every((other) => {
      if (ts.isSpreadElement(other)) return this.mayBeEmpty(other.expression, element);
      const node = unwrap(other); // `[limit && ix, …].filter(Boolean)`
      if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].some(isFalsy);
      return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    });
  }

  /** Whether the code shows that a list has no elements on some path to `use`. */
  private mayBeEmpty(list: ts.Expression, use: ts.Node, depth = 0): boolean {
    if (depth >= MAX_DEPTH) {
      this.limit(list);
      return true;
    }
    const node = unwrap(list);
    const isEmpty = (other: ts.Expression): boolean => this.mayBeEmpty(other, use, depth + 1);
    if (ts.isArrayLiteralExpression(node)) return node.elements.every((element) => ts.isSpreadElement(element) && isEmpty(element.expression));
    if (ts.isConditionalExpression(node)) return isEmpty(node.whenTrue) || isEmpty(node.whenFalse);
    if (ts.isBinaryExpression(node)) return /^(\?\?|\|\|)$/.test(node.operatorToken.getText()) && isEmpty(node.right);
    if (!ts.isIdentifier(node)) return false;
    const symbol = this.symbolOf(node);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    const written = (this.writes.get(symbol) ?? []).filter((value) => value.getSourceFile() === use.getSourceFile() && value.pos < use.pos);
    return isEmpty(declaration.initializer) && !alwaysBefore(written, use) && !this.isFilledBefore(node, use);
  }

  /** Whether there may be nothing in the transaction yet at this `.add()`. */
  private isFirstAdd(call: ts.CallExpression, receiver: ts.Expression): boolean {
    if (ts.isNewExpression(receiver)) return true;
    if (ts.isCallExpression(receiver)) return false;
    const [symbol, path] = this.address(receiver, 'add');
    if (!symbol) return true;
    const decl = symbol.valueDeclaration;
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isCallExpression(decl.initializer) && this.apiOf(decl.initializer) === 'add') return false;
    const earlier = (this.appends.get(symbol)?.get(path) ?? []).filter((prior) =>
      prior.getSourceFile() === call.getSourceFile() && prior.pos < call.pos && enclosingFunction(prior) === enclosingFunction(call));
    return !alwaysBefore(earlier, call);
  }

  /**
   * Whether a fetched nonce account is used for more than inspection: its value is read outside a log
   * call, or the account object is handed on.
   */
  isNonceValueUsed(fetch: ts.CallExpression, requireRead = false): boolean {
    const visited = new Set<ts.Node>();
    const used = (value: ts.Node): boolean => {
      const node = outermost(value);
      if (visited.has(node)) return false;
      if (visited.size >= 256) {
        this.limit(node);
        return false;
      }
      visited.add(node);
      const parent = node.parent;

      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        const name = parent.name.text;
        if (name === 'nonce' || name === 'blockhash') return !isInspection(parent);
        if (name === 'value' || name === 'data') return used(parent);
        const call = parent.parent;
        if (!ts.isCallExpression(call) || call.expression !== parent) return false;
        const callback = call.arguments[0] && unwrap(call.arguments[0]);
        if (callback && (name === 'then' || CALLBACK_METHODS.has(name))) {
          if (!isFunction(callback)) return !requireRead;
          return (callback.parameters[0] && usedName(callback.parameters[0].name)) || (/^(filter|find|findLast)$/.test(name) && used(call));
        }
        return (ELEMENT_METHODS.has(name) || SUBLIST_METHODS.has(name)) && used(call);
      }
      if (ts.isElementAccessExpression(parent) && parent.expression === node) return used(parent);
      if (ts.isVariableDeclaration(parent)) return usedName(parent.name);
      if (ts.isForOfStatement(parent) && ts.isVariableDeclarationList(parent.initializer)) return usedName(parent.initializer.declarations[0]!.name);
      if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind)) return !requireRead && parent.right === node;
      if (ts.isExpressionStatement(parent) || ts.isIfStatement(parent) || ts.isPrefixUnaryExpression(parent) || ts.isBinaryExpression(parent)) return false;
      if (ts.isConditionalExpression(parent) && parent.condition === node) return false;
      return !requireRead && !isInspection(node);
    };
    const usedName = (name: ts.BindingName): boolean => {
      if (ts.isIdentifier(name)) return usedSymbol(this.symbolOf(name));
      const isList = ts.isArrayBindingPattern(name);
      return bindings(name).some((bound) => (isList || /^(nonce|blockhash|value|data)$/.test(boundName(bound))) && usedSymbol(this.symbolOf(bound)));
    };
    const usedSymbol = (symbol: ts.Symbol | undefined): boolean =>
      symbol !== undefined &&
      this.referencesTo(symbol).some((reference) => {
        const type = symbol.declarations?.[0];
        // A destructured `nonce` is already the value itself.
        if (type && ts.isBindingElement(type) && /^(nonce|blockhash)$/.test(boundName(type.name as ts.Identifier))) return !isInspection(reference);
        return used(reference);
      });
    return used(fetch);
  }
}

// ---- Syntax helpers ------------------------------------------------------------------------------

/** Strips syntax that does not change the value: parentheses, casts, `!`, `satisfies` and `await`. */
export function unwrap(node: ts.Expression): ts.Expression {
  while (isWrapper(node)) node = node.expression;
  return node;
}

/** The inverse of `unwrap`: the outermost expression with the same value. */
export function outermost(node: ts.Node): ts.Node {
  while (node.parent && isWrapper(node.parent) && node.parent.expression === node) node = node.parent;
  return node;
}

function isWrapper(
  node: ts.Node,
): node is ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.SatisfiesExpression | ts.TypeAssertion | ts.AwaitExpression {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isAwaitExpression(node)
  );
}

export function isAssignment(operator: ts.SyntaxKind): boolean {
  return (
    operator === ts.SyntaxKind.EqualsToken ||
    operator === ts.SyntaxKind.QuestionQuestionEqualsToken ||
    operator === ts.SyntaxKind.BarBarEqualsToken
  );
}

export function calleeName(node: ts.CallExpression | ts.NewExpression): string | undefined {
  const callee = unwrap(node.expression);
  return ts.isIdentifier(callee) ? callee.text : memberKey(callee);
}

export const LIFETIME_FIELDS = ['recentBlockhash', 'lifetimeToken', 'lifetimeSpecifier', 'LifetimeSpecifier'];

export function propertyName(name: ts.Node): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
}

export function memberKey(target: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  if (!ts.isElementAccessExpression(target)) return undefined;
  const key = unwrap(target.argumentExpression);
  return ts.isStringLiteralLike(key) ? key.text : undefined;
}

export function findProperty(object: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined {
  return object.properties.find(
    (property) => property.name && propertyName(property.name) === name,
  );
}

const isKnown = (shape: Shape): boolean => shape.kind !== 'unknown';

/** Adds a name met on the way to values, or lists of values, that are only known by such names. */
function withHint(shapes: Shape[], name: string): Shape[] {
  const add = (shape: Shape): Shape => (shape.kind === 'unknown' ? { ...shape, hints: [name, ...shape.hints] } : shape);
  return shapes.map((shape) =>
    shape.kind === 'list' && !shape.elements.every(isKnown) ? { ...shape, elements: shape.elements.map(add) } : add(shape),
  );
}

export function propertyValue(property: ts.ObjectLiteralElementLike): ts.Expression | undefined {
  if (ts.isPropertyAssignment(property)) return property.initializer;
  return ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
}

export function isNullish(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  return node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined') || ts.isVoidExpression(node);
}

const isFalsy = (expression: ts.Expression): boolean => isNullish(expression) || unwrap(expression).kind === ts.SyntaxKind.FalseKeyword;

export function isFunction(node: ts.Node): node is FunctionNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

export function enclosingFunction(node: ts.Node): ts.Node {
  let current = node.parent;
  while (current && !isFunction(current) && !ts.isSourceFile(current)) current = current.parent;
  return current;
}

/** The module named by `require('x')` or `import('x')`. */
export function requiredModule(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
  if (!isRequire && node.expression.kind !== ts.SyntaxKind.ImportKeyword) return undefined;
  const specifier = node.arguments[0];
  return specifier && ts.isStringLiteralLike(specifier) ? specifier.text : undefined;
}

function importedModules(file: ts.SourceFile): string[] {
  const modules: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      modules.push(node.moduleSpecifier.text);
      return;
    }
    if (ts.isExternalModuleReference(node) && ts.isStringLiteralLike(node.expression)) modules.push(node.expression.text);
    const required = requiredModule(node);
    if (required !== undefined) modules.push(required);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return modules;
}

type AliasDeclaration = ts.ImportSpecifier | ts.ExportSpecifier | ts.ImportClause | ts.NamespaceImport | ts.ImportEqualsDeclaration;

function isAliasDeclaration(node: ts.Node): node is AliasDeclaration {
  return (
    ts.isImportSpecifier(node) ||
    ts.isExportSpecifier(node) ||
    ts.isImportClause(node) ||
    ts.isNamespaceImport(node) ||
    ts.isImportEqualsDeclaration(node)
  );
}

/** Whether this is the local name of something from elsewhere: `x` in `import x`, `{ y as x }` or `const { x } = require('y')`. */
function isImportedName(identifier: ts.Identifier): boolean {
  const { parent } = identifier;
  if ((parent as { name?: ts.Node }).name !== identifier) return false;
  if (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent)) {
    const { root } = bindingPath(parent);
    return root.initializer !== undefined && requiredModule(calleeRoot(root.initializer)) !== undefined;
  }
  return isAliasDeclaration(parent);
}

/** `require('x')` in `require('x').y.z`. */
function calleeRoot(expression: ts.Expression): ts.Expression {
  const node = unwrap(expression);
  return ts.isPropertyAccessExpression(node) ? calleeRoot(node.expression) : node;
}

function moduleSpecifierOf(alias: AliasDeclaration): string | undefined {
  if (ts.isImportEqualsDeclaration(alias)) {
    const reference = alias.moduleReference;
    return ts.isExternalModuleReference(reference) && ts.isStringLiteralLike(reference.expression) ? reference.expression.text : undefined;
  }
  let node: ts.Node = alias;
  while (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) {
    if (!node.parent) return undefined;
    node = node.parent;
  }
  return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
}

/** `a`, `a.b.c`, `require('x')`, `require('x').y`: expressions that only name something. */
function isNameChain(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  if (ts.isPropertyAccessExpression(node)) return isNameChain(node.expression);
  return ts.isIdentifier(node) || requiredModule(node) !== undefined;
}

/** The declaration a destructured name belongs to, and the property path leading to it. */
function bindingPath(element: ts.BindingElement | ts.VariableDeclaration): { root: ts.VariableDeclaration | ts.ParameterDeclaration; path: string[] } {
  const path: string[] = [];
  let current: ts.BindingElement | ts.VariableDeclaration | ts.ParameterDeclaration = element;
  while (ts.isBindingElement(current)) {
    const pattern: ts.BindingPattern = current.parent;
    if (ts.isArrayBindingPattern(pattern)) path.unshift(String(pattern.elements.indexOf(current)));
    else path.unshift((current.propertyName ?? current.name).getText());
    current = pattern.parent;
  }
  return { root: current, path };
}

function bindings(name: ts.BindingName): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) => (ts.isBindingElement(element) ? bindings(element.name) : []));
}

/** The property a destructured variable was taken from: `nonce` for `{ nonce: value }`. */
function boundName(name: ts.Identifier): string {
  const element = name.parent;
  return ts.isBindingElement(element) && element.propertyName ? element.propertyName.getText() : name.text;
}

function isDeclarationName(identifier: ts.Identifier): boolean {
  const { parent } = identifier;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  return (parent as { name?: ts.Node }).name === identifier && !ts.isPropertyAccessExpression(parent);
}

/** The function a declaration introduces: itself, or the function it is given as a value. */
function bodyOwner(declaration: ts.Node): FunctionNode | undefined {
  if (isFunction(declaration)) return declaration.body ? declaration : undefined;
  const assigned = valueOfDeclaration(declaration);
  const value = assigned && unwrap(assigned);
  return value && isFunction(value) ? value : undefined;
}

/** The value in `const x = …`, `{ x: … }`, `export default …`, `module.exports = …` and `exports.x = …`. */
function valueOfDeclaration(declaration: ts.Node): ts.Expression | undefined {
  if (ts.isExportAssignment(declaration)) return declaration.expression;
  if (ts.isBinaryExpression(declaration)) return declaration.right;
  if (ts.isPropertyAccessExpression(declaration)) return ts.isBinaryExpression(declaration.parent) ? declaration.parent.right : undefined;
  return (declaration as { initializer?: ts.Expression }).initializer;
}

/** The checker has no public way to ask for this when a declaration has no name, like `export default () => …`. */
const symbolDeclaredBy = (declaration: ts.Node): ts.Symbol | undefined => (declaration as { symbol?: ts.Symbol }).symbol;

export function returnsOf(fn: FunctionNode): ts.Expression[] {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (isFunction(node)) return;
    if (ts.isReturnStatement(node) && node.expression) found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn.body, visit);
  return found;
}

function chainRoot(expression: ts.Expression): ts.Expression {
  let node = unwrap(expression);
  while (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) node = unwrap(node.expression.expression);
  return node;
}

function enclosingPipe(node: ts.Node): ts.CallExpression | undefined {
  for (let current = node.parent; current && !ts.isStatement(current); current = current.parent) {
    if (ts.isCallExpression(current) && calleeName(current) === 'pipe') return current;
  }
  return undefined;
}

/** The parts of a statement or expression that do not always run, and whether one of them always does. */
function branchesOf(node: ts.Node): { branches: readonly (ts.Node | undefined)[]; oneRuns: boolean } {
  if (ts.isIfStatement(node)) return { branches: [node.thenStatement, node.elseStatement], oneRuns: node.elseStatement !== undefined };
  if (ts.isConditionalExpression(node)) return { branches: [node.whenTrue, node.whenFalse], oneRuns: true };
  if (ts.isCaseBlock(node)) return { branches: node.clauses, oneRuns: node.clauses.some(ts.isDefaultClause) };
  if (ts.isTryStatement(node)) return { branches: [node.catchClause], oneRuns: false };
  const isShortCircuit = ts.isBinaryExpression(node) && /^(&&|\|\||\?\?)$/.test(node.operatorToken.getText());
  return { branches: isShortCircuit ? [node.right] : [], oneRuns: false };
}

/**
 * Whether at least one of `earlier` has run on every path that leads to `later`. An instruction that is only
 * sometimes added in front of another does not keep that one from being the first.
 *
 * Loops and callbacks count as running: `for (const ix of setup) tx.add(ix)`.
 *
 * @param given something else that is known to have run
 */
function alwaysBefore(earlier: readonly ts.Node[], later: ts.Node, given: ts.Node = later): boolean {
  const covered = new Set<ts.Node>();
  return earlier.some((start) => {
    for (let node = start; node.parent; node = node.parent) {
      const { branches, oneRuns } = branchesOf(node.parent);
      const isBranch = branches.includes(node);
      if (isWithin(later, node.parent)) return !isBranch;
      if (!isBranch || isWithin(given, node)) continue;
      covered.add(node);
      if (!oneRuns || !branches.every((branch) => branch && covered.has(branch))) return false;
    }
    return false;
  });
}

/** `list.push(x)`, `list.unshift(x)` or `list.splice(i, n, x)`; or only those that put `x` in front. */
function isInsertion(call: ts.CallExpression, inFront = false): boolean {
  const name = calleeName(call);
  const [start] = call.arguments;
  if (!start) return false;
  if (name === 'splice') return call.arguments.length > 2 && (!inFront || start.getText() === '0');
  return name === 'unshift' || (name === 'push' && !inFront);
}

export function isWithin(node: ts.Node, container: ts.Node): boolean {
  return node.pos >= container.pos && node.end <= container.end && node.getSourceFile() === container.getSourceFile();
}

/** The function outside of which a variable or parameter cannot be mentioned, if there is one. */
function localScope(symbol: ts.Symbol | undefined): ts.Node | undefined {
  const declaration = symbol?.declarations?.[0];
  if (!declaration || !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration) || ts.isBindingElement(declaration))) return undefined;
  if (ts.isParameter(declaration) && ts.isParameterPropertyDeclaration(declaration, declaration.parent)) return undefined; // `this.x`
  const scope = enclosingFunction(declaration);
  return isFunction(scope) ? scope : undefined;
}

/** Whether a value only ends up in a log line or an assertion. */
export function isInspection(value: ts.Node): boolean {
  let node = value;
  while (node.parent && !ts.isStatement(node.parent) && !isFunction(node.parent) && !ts.isVariableDeclaration(node.parent)) {
    const { parent } = node;
    if (ts.isCallExpression(parent) && parent.expression !== node) {
      const names = calleeChain(parent.expression);
      // `log(x)` itself; the owner in `this.logger.info(x)` and `expect(x).not.toBe(y)`.
      const inspectors = names.length > 1 ? names.slice(0, -1) : names;
      if (inspectors.some((name) => INSPECTOR.test(name))) return true;
      if (!/^(String|stringify|toString|toBase58)$/.test(calleeName(parent) ?? '')) return false;
    }
    if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind)) return false;
    node = parent;
  }
  return false;
}

const INSPECTOR = /^(console|log|logger|expect|assert|should|t)$/i;

/** The names from the root of a callee to the function itself: `expect(x).not.toBe` -> expect, not, toBe. */
function calleeChain(callee: ts.Expression): string[] {
  const names: string[] = [];
  for (let node = unwrap(callee); ; node = unwrap(node.expression)) {
    if (ts.isIdentifier(node)) return [node.text, ...names];
    if (ts.isPropertyAccessExpression(node)) names.unshift(node.name.text);
    else if (!ts.isCallExpression(node)) return names;
  }
}

function append<K, V>(map: Map<K, V[]>, key: K | undefined, value: V): void {
  if (key === undefined) return;
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const none = (): Lifetime => ({ flags: 0, sources: [] });

function merge(...lifetimes: Lifetime[]): Lifetime {
  return {
    flags: lifetimes.reduce((flags, lifetime) => flags | lifetime.flags, 0),
    sources: [...new Set(lifetimes.flatMap((lifetime) => lifetime.sources))],
  };
}
