import { hasWord, mentionsNonce, namesNonceValue } from '../names.ts';
import type { Node } from './syntax.ts';

/** Which kinds of blockhash can reach an expression. A bit set: one variable may hold either. */
export const NONCE = 1;
export const RECENT = 2;

/**
 * An abstract value: just enough structure to follow a nonce from its account to a blockhash slot.
 * A list, map, `Option` or lock is not told apart from what it holds.
 */
type Shape =
  | { kind: 'hash'; flags: number; sources: Node[] }
  /** The raw account, then `nonce::state::Versions`, `State`, `Data`, and the `DurableNonce` inside. */
  | { kind: 'nonceAccount' | 'nonceVersions' | 'nonceState' | 'nonceData' | 'durableNonce'; sources: Node[] }
  | { kind: 'struct'; node: Node }
  | { kind: 'replacement' }
  /** Also an entry of a map. */
  | { kind: 'tuple'; items: (Node | Shape[])[] }
  /** Not resolvable; `hints` are the names met on the way, `param` the parameter it came in through. */
  | { kind: 'unknown'; hints: string[]; param?: Parameter };

export interface Parameter {
  fn: Node;
  index: number;
}

/** A name introduced by a `let`, pattern, parameter or constant, visible in `[from, to)`. */
export interface Binding {
  name: string;
  from: number;
  to: number;
  /** What the pattern is matched against, and the steps from there to the name. */
  value: Node | undefined;
  steps: string[];
  /** `Type.field`, for a name in a pattern like `Type { field }` or `Variant(name)`. */
  field: string | undefined;
  type: Node | undefined;
  param: Parameter | undefined;
}

export interface Lifetime {
  flags: number;
  sources: Node[];
}

/** Return their receiver unchanged as far as lifetimes are concerned. */
const TRANSPARENT_METHODS = new Set([
  'unwrap', 'expect', 'unwrap_or_default', 'clone', 'cloned', 'copied', 'to_owned', 'into', 'try_into', 'as_ref', 'as_mut',
  'as_deref', 'borrow', 'ok', 'ok_or', 'ok_or_else', 'map_err', 'context', 'with_context', 'wrap_err', 'await', 'iter', 'into_iter',
]);
/** Return what their receiver holds, some of it, or the same value in another form. */
const ACCESS_METHODS = new Set([
  'back', 'borrow_mut', 'choose', 'collect', 'cycle', 'drain', 'entry', 'filter', 'find', 'first', 'first_mut', 'flatten', 'front', 'get',
  'get_mut', 'into_inner', 'into_values', 'iter_mut', 'last', 'last_mut', 'load', 'lock', 'max_by_key', 'min_by_key', 'next', 'nth', 'or_default',
  'parse', 'peek', 'peekable', 'pop', 'pop_back', 'pop_front', 'read', 'remove', 'replace', 'rev', 'skip', 'skip_while', 'swap_remove', 'take',
  'take_while', 'to_bytes', 'to_string', 'to_vec', 'unzip', 'values', 'values_mut', 'write',
]);
/** Put their last argument in the receiver. */
const ADDING_METHODS = new Set([
  'append', 'extend', 'extend_from_slice', 'get_or_insert', 'get_or_insert_with', 'insert', 'or_insert', 'or_insert_with', 'push', 'push_back',
  'push_front', 'put', 'replace', 'set', 'store',
]);
const FALLBACK_METHODS = new Set(['unwrap_or', 'unwrap_or_else', 'or', 'or_else', 'chain']);
const MAPPING_METHODS = new Set(['map', 'and_then', 'then', 'map_or', 'map_or_else', 'flat_map', 'filter_map', 'find_map', 'map_while']);
/** Call a closure with what their receiver holds, other than to compute another value from it. */
const VISITING_METHODS = new Set([
  'all', 'any', 'filter', 'find', 'for_each', 'inspect', 'is_some_and', 'max_by_key', 'min_by_key', 'position', 'retain', 'skip_while',
  'take_while', 'try_for_each',
]);
export const RECENT_BLOCKHASH_METHOD = /^(get_)?(new_)?(confirmed_)?(latest|recent|last)_blockhash/;
/** `Some(x)`, `Hash::new_from_array(x)`: wrappers and conversions around a single value. */
const TRANSPARENT_FUNCTION =
  /^(Some|Ok|(Box|Arc|Rc|Cell|RefCell|Mutex|RwLock)::(new|clone)|Hash::(new|from|new_from_array|from_str)|Cow::(Owned|Borrowed)|(Vec|VecDeque|(Hash|BTree)(Map|Set))::from(_iter)?|iter::once|mem::(take|replace))$/;

/** Crates that ship Solana's types. */
const SOLANA_CRATE = /^(solana|agave|anchor|spl|mpl|jito|litesvm|mollusk)(_|$)/;
/** Programs that replace durable nonces. They have nonces of their own, which SIMD-0723 does not affect. */
const REPLACEMENT_CRATE = /programmatic_signer|^vector_(signer|interface|program)$/;
/** Names that place a file in Solana code even when its imports go through a prelude. */
const SOLANA_NAME = /^(Pubkey|AccountInfo|RpcClient|system_instruction|recent_blockhash)$/;
const LOCAL_PATH = /^(crate|self|super|Self)$/;

const CONTAINER_TYPE =
  /^(Option|Result|Box|Arc|Rc|Vec|VecDeque|HashSet|BTreeSet|Cow|Pin|Mutex(Guard)?|RwLock(Read|Write)?(Guard)?|Cell|RefCell|Ref|RefMut|OnceCell|OnceLock)$/;
const MAP_TYPE = /^(Hash|BTree|Index|Dash)Map$/;
/** Types that need no import. */
const STANDARD_TYPE = /^(String|str|[iu](8|16|32|64|128|size)|f32|f64|bool|char)$/;
const LIST_ADAPTER = /^(chain|collect|concat|to_vec|map|filter|filter_map|flat_map|enumerate|zip|for_each|fold)$/;
const HASH_LITERAL = /^"[1-9A-HJ-NP-Za-km-z]{32,44}"$/;
const SIGN_METHOD = /^(try_)?(partial_)?sign(_unchecked)?$/;
const TRANSACTION_TYPE = /Transaction$/;
const MESSAGE_TYPE = /^(Legacy|Versioned)?Message(V\d)?$|^V\dMessage$/;

const MAX_DEPTH = 24;
/** Bounds the work per question asked, which could otherwise explode where many assignments refer to each other. */
const MAX_STEPS = 5000;
/** Alternatives kept per variable. They would multiply where variables refer to each other. */
const MAX_SHAPES = 200;

export class Model {
  readonly root: Node;
  private readonly aliases = new Map<string, string[]>();
  private readonly globs: string[][] = [];
  private readonly functions = new Map<string, Node[]>();
  private readonly calls = new Map<string, Node[]>();
  /** The types of struct fields by `Type.field`. Tuple structs have `Type.0` and so on. */
  private readonly fieldTypes = new Map<string, Node>();
  /** Expressions that put a value in a field: `Type { field }`, `Type(value)`, `value.field = …` and `value.field.push(…)`. */
  private readonly fieldWrites: Node[] = [];
  private storedValues: Map<string, (() => Shape[])[]> | undefined;
  private readonly bindings = new Map<string, Binding[]>();
  private readonly identifiers = new Map<string, Node[]>();
  private readonly references = new Map<string, Map<Binding, Node[]>>();
  /** Every name the code mentions, imports included. */
  private readonly names = new Set<string>();
  private readonly modules = new Set<string>();
  /** The assignments and calls like `draft.list.push(x)` that change a field of one variable. */
  private readonly fieldChanges = new Map<Binding, Map<string, Node[]>>();
  /** The calls that put something in a list, by the variable that first held it. */
  private readonly insertions = new Map<Binding, Node[]>();
  private readonly ids = new Map<object, number>();
  private readonly known = new Map<object, Shape[]>();
  private readonly lifetimes = new Map<object, Lifetime>();
  private readonly active = new Set<object>();
  private depth = 0;
  private steps = 0;
  private cuts = 0;
  private typeDepth = 0;
  limited = false;
  /** Whether the file is Solana code, for names other ecosystems use too: `tx.sign(...)`, `Transaction::new(...)`. */
  readonly usesSolana: boolean;

  constructor(root: Node) {
    this.root = root;
    this.index(root);
    this.indexChanges();
    this.usesSolana = [...this.names].some((name) => SOLANA_CRATE.test(name) || SOLANA_NAME.test(name));
  }

  // ---- Names -----------------------------------------------------------------------------------

  private index(node: Node): void {
    switch (node.type) {
      case 'use_declaration':
        this.indexUse(node.child('argument'), []);
        for (const path of [...this.aliases.values(), ...this.globs]) for (const name of path) this.names.add(name);
        return;
      case 'attribute_item':
      case 'inner_attribute_item':
        return;
      case 'mod_item':
        this.modules.add(node.child('name')!.text);
        break;
      case 'function_item':
        append(this.functions, node.child('name')!.text, node);
        this.indexParameters(node);
        break;
      case 'closure_expression':
        this.indexClosure(node);
        break;
      case 'call_expression': {
        const method = methodOf(node);
        const name = method?.name ?? segments(node.child('function')).at(-1);
        if (name === undefined) break;
        append(this.calls, name, node);
        if (method ? ADDING_METHODS.has(name) : /^(?!(Some|Ok|Err)$)[A-Z]/.test(name)) this.fieldWrites.push(node);
        break;
      }
      case 'struct_item':
      case 'enum_variant':
        this.indexFields(node);
        break;
      case 'struct_expression':
        this.fieldWrites.push(node);
        break;
      case 'assignment_expression':
        if (node.child('left')!.type !== 'identifier') this.fieldWrites.push(node);
        break;
      case 'let_declaration':
        this.bind(node.child('pattern'), node.child('value'), node.child('type'), node.end, node.parent!.end);
        break;
      case 'let_condition': {
        const owner = ancestor(node, (candidate) => /^(if|while)_expression$/.test(candidate.type) || candidate.type === 'match_arm');
        const scope = owner?.child('consequence') ?? owner?.child('body') ?? owner;
        this.bind(node.child('pattern'), node.child('value'), undefined, node.end, scope?.end ?? node.end);
        break;
      }
      case 'match_arm': {
        const scrutinee = ancestor(node, (candidate) => candidate.type === 'match_expression')?.child('value');
        this.bind(node.child('pattern'), scrutinee, undefined, node.start, node.end);
        break;
      }
      case 'for_expression':
        this.bind(node.child('pattern'), node.child('value'), undefined, node.child('body')!.start, node.end);
        break;
      case 'const_item':
      case 'static_item':
        this.bind(node.child('name'), node.child('value'), node.child('type'), 0, this.root.end);
        break;
      case 'identifier':
        append(this.identifiers, node.text, node);
        this.names.add(node.text);
        break;
      case 'type_identifier':
        this.names.add(node.text);
        break;
    }
    for (const child of node.children) this.index(child);
  }

  private indexUse(node: Node | undefined, prefix: string[]): void {
    if (!node) return;
    switch (node.type) {
      case 'scoped_use_list':
        this.indexUse(node.child('list'), [...prefix, ...segments(node.child('path'))]);
        return;
      case 'use_list':
        for (const child of node.children) this.indexUse(child, prefix);
        return;
      case 'use_wildcard':
        this.globs.push([...prefix, ...segments(node.children[0])]);
        return;
      case 'use_as_clause':
        this.aliases.set(node.child('alias')!.text, [...prefix, ...segments(node.child('path'))]);
        return;
      case 'self':
        this.aliases.set(prefix.at(-1)!, prefix);
        return;
      default: {
        const path = [...prefix, ...segments(node)];
        if (path.length > 0) this.aliases.set(path.at(-1)!, path);
      }
    }
  }

  private indexFields(owner: Node): void {
    const name = owner.child('name')!.text;
    const body = owner.child('body')?.children ?? [];
    for (const field of body) if (field.type === 'field_declaration') this.fieldTypes.set(`${name}.${field.child('name')!.text}`, field.child('type')!);
    body.filter((child) => child.field === 'type').forEach((type, index) => this.fieldTypes.set(`${name}.${index}`, type));
  }

  private indexParameters(fn: Node): void {
    const body = fn.child('body');
    if (!body) return;
    this.parametersOf(fn).forEach((parameter, index) => {
      this.bind(parameter.child('pattern'), undefined, parameter.child('type'), body.start, body.end, { fn, index });
    });
  }

  /** `.map(|account| ...)` binds the closure's parameter to the receiver. */
  private indexClosure(closure: Node): void {
    const body = closure.child('body')!;
    const call = closure.parent?.type === 'arguments' ? closure.parent.parent : undefined;
    const method = call && methodOf(call);
    const receiver = method && [MAPPING_METHODS, VISITING_METHODS, FALLBACK_METHODS].some((names) => names.has(method.name)) ? method.receiver : undefined;
    this.parametersOf(closure).forEach((parameter, index) => {
      this.bind(patternOf(parameter), receiver, parameter.child('type'), body.start, body.end, receiver ? undefined : { fn: closure, index });
    });
  }

  private bind(
    pattern: Node | undefined,
    value: Node | undefined,
    type: Node | undefined,
    from: number,
    to: number,
    param?: Parameter,
    steps: string[] = [],
    field?: string,
  ): void {
    if (!pattern) return;
    const nested = (child: Node | undefined, step?: string, owner?: string): void =>
      this.bind(child, value, undefined, from, to, param, step ? [...steps, step] : steps, owner ?? field);

    switch (pattern.type) {
      case 'identifier':
      case 'shorthand_field_identifier':
        append(this.bindings, pattern.text, { name: pattern.text, from, to, value, steps, field, type, param });
        return;
      case 'match_pattern':
        nested(pattern.children[0]);
        return;
      case 'mut_pattern':
      case 'ref_pattern':
      case 'reference_pattern':
        this.bind(pattern.children.at(-1), value, type, from, to, param, steps, field);
        return;
      case 'captured_pattern':
      case 'or_pattern':
      case 'slice_pattern':
        for (const child of pattern.children) nested(child);
        return;
      case 'tuple_pattern':
        pattern.children.forEach((child, index) => nested(child, String(index)));
        return;
      case 'tuple_struct_pattern': {
        const variant = segments(pattern.child('type')).at(-1) ?? '';
        const inner = pattern.children.filter((child) => child.field !== 'type');
        inner.forEach((child, index) => {
          if (/^(Some|Ok)$/.test(variant)) nested(child);
          else nested(child, index === 0 ? variant : `${variant}.${index}`, `${variant}.${index}`);
        });
        return;
      }
      case 'struct_pattern': {
        const owner = nameOfType(pattern.child('type'));
        for (const child of pattern.children.filter(({ type }) => type === 'field_pattern')) {
          const name = child.child('name') ?? child.children.at(-1)!;
          nested(child.child('pattern') ?? name, name.text, `${owner}.${name.text}`);
        }
        return;
      }
    }
  }

  /** Parameters without `self`, so that positions line up with call arguments. */
  private parametersOf(fn: Node): Node[] {
    const parameters = fn.child('parameters')?.children ?? [];
    return fn.type === 'closure_expression' ? parameters : parameters.filter((child) => child.type === 'parameter');
  }

  /** The binding a name refers to: of those in scope, the one introduced last. */
  bindingOf(identifier: Node): Binding | undefined {
    let found: Binding | undefined;
    for (const binding of this.bindings.get(identifier.text) ?? []) {
      if (identifier.start >= binding.from && identifier.end <= binding.to && (!found || binding.from >= found.from)) found = binding;
    }
    return found;
  }

  private referencesTo(binding: Binding): Node[] {
    // Generated code can repeat a name thousands of times, so resolve all its uses once.
    let uses = this.references.get(binding.name);
    if (!uses) {
      uses = new Map();
      this.references.set(binding.name, uses);
      for (const identifier of this.identifiers.get(binding.name) ?? []) {
        const target = identifier.field === 'pattern' ? undefined : this.bindingOf(identifier);
        if (target) append(uses, target, identifier);
      }
    }
    return uses.get(binding) ?? [];
  }

  /** A path with its first segment expanded through `use`: `Message::new` -> solana_sdk, message, Message, new. */
  pathOf(node: Node | undefined): string[] {
    let path = segments(node);
    for (let hops = 0; hops < MAX_DEPTH; hops++) {
      const expansion = path[0] === undefined ? undefined : this.aliases.get(path[0]);
      if (!expansion || expansion[0] === path[0]) return expansion ? [...expansion, ...path.slice(1)] : path;
      path = [...expansion, ...path.slice(1)];
    }
    this.limited = true;
    return path;
  }

  /** The function or closure in this file that a call leads to, if there is exactly one candidate. */
  functionAt(call: Node): Node | undefined {
    const method = methodOf(call);
    if (!method) return this.functionNamed(call.child('function'));
    const methods = (this.functions.get(method.name) ?? []).filter(takesSelf);
    const type = methods.length > 0 ? this.typeNameOf(method.receiver) : undefined;
    const own = methods.filter((fn) => ownerOf(fn)?.name === type);
    if (own.length > 0) return only(own);
    // Of the other methods, only those of a trait or a blanket `impl` apply to a type that is known.
    return only(this.isConcreteType(type) ? methods.filter((fn) => !this.isConcreteType(ownerOf(fn)?.name)) : methods);
  }

  private functionNamed(callee: Node | undefined): Node | undefined {
    const path = this.pathOf(callee);
    const named = this.functions.get(path.at(-1) ?? '') ?? [];
    if (path.length <= 1) return this.closureNamed(callee) ?? only(named.filter((fn) => !ownerOf(fn)?.isType));
    const owner = path.at(-2) === 'Self' ? implementedType(callee!) : path.at(-2);
    const own = named.filter((fn) => ownerOf(fn)?.name === owner);
    if (own.length > 0) return only(own);
    // `crate::tx::build` may well be this file's `build`.
    return LOCAL_PATH.test(path[0]!) ? only(named) : undefined;
  }

  /** `let build = |hash| …; build(hash)`. */
  private closureNamed(callee: Node | undefined): Node | undefined {
    const binding = callee?.type === 'identifier' ? this.bindingOf(callee) : undefined;
    const value = binding?.value && binding.steps.length === 0 ? innermost(binding.value) : undefined;
    return value?.type === 'closure_expression' ? value : undefined;
  }

  /** The struct that a value is known to be: from `self`, a type annotation, a literal or a constructor. */
  private typeNameOf(node: Node): string | undefined {
    if (this.typeDepth >= MAX_DEPTH) {
      this.limited = true;
      return undefined;
    }
    this.typeDepth++;
    try {
      return this.resolveTypeName(node);
    } finally {
      this.typeDepth--;
    }
  }

  private resolveTypeName(node: Node): string | undefined {
    const inner = unwrapped(node);
    if (inner) return this.typeNameOf(inner);
    switch (node.type) {
      case 'self':
        return implementedType(node);
      case 'struct_expression':
        return nameOfType(node.child('name'));
      case 'identifier': {
        const binding = this.bindingOf(node);
        if (!binding) return this.isLocalType(node.text) ? node.text : undefined; // a unit struct
        if (binding.type) return nameOfType(binding.type);
        if (binding.field) return nameOfType(this.fieldTypes.get(binding.field));
        return binding.value && binding.steps.length === 0 ? this.typeNameOf(binding.value) : undefined;
      }
      case 'field_expression':
        return nameOfType(this.fieldTypes.get(this.fieldKey(node) ?? ''));
      case 'index_expression':
        return this.typeNameOf(node.children[0]!);
      case 'call_expression': {
        const method = methodOf(node);
        if (method && TRANSPARENT_METHODS.has(method.name)) return this.typeNameOf(method.receiver);
        const fn = this.functionAt(node);
        if (fn) return nameOfType(fn.child('return_type'));
        if (method && ACCESS_METHODS.has(method.name)) return this.typeNameOf(method.receiver);
        const type = method ? undefined : this.pathOf(node.child('function')).at(-2);
        return this.isLocalType(type) ? type : undefined; // a derived `Type::default()`
      }
      default:
        return undefined;
    }
  }

  private isLocalType(name: string | undefined): boolean {
    return name !== undefined && this.root.children.some((item) => /^(struct|enum)_item$/.test(item.type) && item.child('name')?.text === name);
  }

  /** Whether a name is that of an actual type, not of a trait or a generic parameter. */
  private isConcreteType(name: string | undefined): boolean {
    return name !== undefined && (this.isLocalType(name) || this.aliases.has(name) || STANDARD_TYPE.test(name));
  }

  /** Whether a path names something of this crate's own, whose body is audited where it is defined. */
  isLocalPath(path: string[]): boolean {
    if (path.length === 1) return this.functions.has(path[0]!);
    return LOCAL_PATH.test(path[0]!) || this.modules.has(path[0]!) || this.isLocalType(path.at(-2));
  }

  /** Whether a path leads into one of Solana's crates: directly, re-exported by another crate, or through a glob import. */
  isSolanaPath(path: string[]): boolean {
    if (SOLANA_CRATE.test(path[0]!)) return true;
    if (this.isLocalPath(path)) return false;
    return path.slice(0, -1).some((segment) => SOLANA_CRATE.test(segment)) || (!this.aliases.has(path[0]!) && this.hasGlob(SOLANA_CRATE));
  }

  /** Whether `Transaction::new` and the like can be Solana's, as opposed to another crate's type of the same name. */
  private isSolanaType(path: string[]): boolean {
    if (this.isSolanaPath(path)) return true;
    const isOtherCrate = path.length > 2 && !LOCAL_PATH.test(path[0]!);
    return !isOtherCrate && !this.isLocalType(path.at(-2)) && this.usesSolana;
  }

  /** Whether a bare function name can come from a glob import of a matching module. */
  hasGlob(pattern: RegExp): boolean {
    return this.globs.some((path) => pattern.test(path.join('::')));
  }

  /** `solana_rpc_client_nonce_utils` and its older home `solana_client::nonce_utils`. */
  nonceUtility(path: string[]): 'fetch' | 'data' | 'state' | 'check' | undefined {
    if (!path.slice(0, -1).some((segment) => /(^|_)nonce_utils$/.test(segment)) || !this.isSolanaPath(path)) return undefined;
    switch (path.at(-1)) {
      case 'get_account':
      case 'get_account_with_commitment':
        return 'fetch';
      case 'data_from_account':
      case 'data_from_state':
        return 'data';
      case 'state_from_account':
        return 'state';
      case 'account_identity_ok':
        return 'check';
      default:
        return undefined;
    }
  }

  isReplacement(path: string[]): boolean {
    return path.some((segment) => REPLACEMENT_CRATE.test(segment));
  }

  /** `nonce::State`, `nonce::state::{State, Versions, Data, DurableNonce}` under any of Solana's crates. */
  isNonceState(path: string[]): boolean {
    return /(^|::)(solana_)?nonce::((state|versions)::)?(State|Versions|Data|DurableNonce)$/.test(path.join('::')) && this.isSolanaPath(path);
  }

  callsTo(fn: Node): Node[] {
    return (this.calls.get(nameOf(fn) ?? '') ?? []).filter((call) => this.functionAt(call) === fn);
  }

  // ---- Values ----------------------------------------------------------------------------------

  evaluate(node: Node | undefined): Shape[] {
    if (!node) return [];
    if (this.active.has(node) || this.isExhausted()) return this.cut([]);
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

  private isExhausted(): boolean {
    if (this.depth === 0) this.steps = 0;
    if (this.depth < MAX_DEPTH && this.steps++ < MAX_STEPS) return false;
    this.limited = true;
    return true;
  }

  /** The distinct alternatives, resolved ones first. */
  private distinct(shapes: Shape[]): Shape[] {
    const unique = new Map<string, Shape>();
    for (const shape of shapes) {
      const key = this.keyOf(shape);
      if (!unique.has(key)) unique.set(key, shape);
    }
    const found = [...unique.values()];
    // A nonce can be among those left out.
    if (found.length > MAX_SHAPES) this.limited = true;
    return [...found.filter(isKnown), ...found.filter((shape) => !isKnown(shape))].slice(0, MAX_SHAPES);
  }

  /** The same for shapes that say the same: many statements can store one value. */
  private keyOf(shape: Shape): string {
    const id = (object: object): number => {
      const known = this.ids.get(object) ?? this.ids.size;
      this.ids.set(object, known);
      return known;
    };
    switch (shape.kind) {
      case 'replacement':
        return shape.kind;
      case 'struct':
        return `struct ${id(shape.node)}`;
      case 'tuple':
        return `tuple ${shape.items.map(id).join()}`;
      case 'unknown':
        return JSON.stringify([shape.hints, shape.param && id(shape.param.fn), shape.param?.index]);
      default:
        return `${shape.kind} ${'flags' in shape ? shape.flags : ''} ${shape.sources.map(id).join()}`;
    }
  }

  private evaluateNode(node: Node): Shape[] {
    const inner = unwrapped(node);
    if (inner) return this.evaluate(inner);

    switch (node.type) {
      case 'identifier': {
        const binding = this.bindingOf(node);
        if (!binding) return [{ kind: 'unknown', hints: [node.text] }];
        const changes = this.changes(binding, '', node);
        return changes ?? this.evaluateBinding(binding);
      }
      case 'field_expression': {
        const [owner, name] = [node.child('value')!, node.child('field')!.text];
        const [binding, path] = this.address(owner, name);
        const assigned = binding && this.changes(binding, path, node);
        if (assigned) return assigned;
        const owners = this.evaluate(owner);
        const shapes = owners.flatMap((shape) => this.member(shape, name));
        if (owners.some((shape) => shape.kind === 'struct') || shapes.some(isFollowed)) return shapes;
        return this.orStored(shapes, this.fieldKey(node));
      }
      case 'call_expression':
        return this.evaluateCall(node);
      case 'struct_expression':
        return [{ kind: 'struct', node }];
      case 'tuple_expression':
        return [{ kind: 'tuple', items: node.children }];
      case 'array_expression':
        return node.children.flatMap((child) => (child.field === 'length' ? [] : this.evaluate(child)));
      case 'string_literal':
        return HASH_LITERAL.test(node.text) ? [{ kind: 'hash', flags: 0, sources: [] }] : [];
      case 'macro_invocation': {
        const name = segments(node.child('macro')).at(-1) ?? '';
        if (name === 'hash' && /"[1-9A-HJ-NP-Za-km-z]{32,44}"/.test(node.text)) return [{ kind: 'hash', flags: 0, sources: [] }];
        const args = node.children.find((child) => child.type === 'macro_arguments')?.children ?? [];
        if (name === 'vec') return args.flatMap((child) => (child.field === 'length' ? [] : this.evaluate(child)));
        return /^(try_)?join$/.test(name) ? [{ kind: 'tuple', items: args }] : [];
      }
      case 'block':
      case 'unsafe_block':
      case 'async_block':
        return this.evaluate(tailOf(node));
      case 'if_expression':
        return [...this.evaluate(node.child('consequence')), ...this.evaluate(node.child('alternative')?.children.at(-1))];
      case 'match_expression':
        return (node.child('body')?.children ?? []).flatMap((arm) => this.evaluate(arm.child('value')));
      case 'closure_expression':
        return this.evaluate(node.child('body'));
      case 'scoped_identifier':
        return [{ kind: 'unknown', hints: segments(node).slice(-2) }];
      case 'self':
        return [{ kind: 'unknown', hints: [] }];
      case 'index_expression':
        return this.evaluate(node.children[0]);
      default:
        return [];
    }
  }

  /** `Type.field` for an access whose type is known. */
  private fieldKey(access: Node): string | undefined {
    const type = this.typeNameOf(access.child('value')!);
    return type && `${type}.${access.child('field')!.text}`;
  }

  /** Keep field paths under their own binding, including reads through &borrowed aliases. */
  private address(owner: Node, path: string): [Binding | undefined, string] {
    let node = holderOf(owner);
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      if (node.type === 'field_expression') {
        path = node.child('field')!.text + '.' + path;
        node = holderOf(node.child('value')!);
        continue;
      }
      const binding = node.type === 'identifier' ? this.bindingOf(node) : undefined;
      if (!binding?.value || binding.steps.length || binding.value.end > binding.from) return [binding, path];
      const inner = innermost(binding.value);
      if (inner.type !== 'identifier' && inner.type !== 'field_expression') return [binding, path];
      node = inner;
    }
    this.limited = true;
    return [undefined, path];
  }

  /** The variable that first held the list an expression names, seen through `let list = &mut instructions`. */
  private listAt(node: Node): Binding | undefined {
    const list = innermost(node);
    if (list.type !== 'identifier') return undefined;
    const [root, path] = this.address(list, '');
    return root && path === '' ? root : this.bindingOf(list);
  }

  private indexChanges(): void {
    const add = (binding: Binding, path: string, write: Node) => {
      const changes = this.fieldChanges.get(binding) ?? new Map<string, Node[]>();
      this.fieldChanges.set(binding, changes);
      append(changes, path, write);
    };
    for (const write of this.fieldWrites) {
      const target = write.child('left') ?? methodOf(write)?.receiver;
      if (!target) continue;
      const field = holderOf(target);
      const list = isInsertion(write) ? this.listAt(field) : undefined;
      if (list) append(this.insertions, list, write);
      if (field.type !== 'field_expression') continue;
      const [binding, path] = this.address(field.child('value')!, field.child('field')!.text);
      if (!binding) continue;
      add(binding, path, write);
      // A helper writing through a mutable reference changes only the objects passed to it.
      if (binding.param && binding.type?.type === 'reference_type') {
        for (const call of this.callsTo(binding.param.fn)) {
          const arg = argumentsOf(call)[binding.param.index];
          if (!arg) continue;
          const [actual, key] = this.address(arg, path);
          if (actual) add(actual, key, write);
        }
      }
    }
  }

  private changes(binding: Binding, field: string, read: Node): Shape[] | undefined {
    let writes = this.fieldChanges.get(binding)?.get(field);
    if (!field && !writes) {
      writes = this.referencesTo(binding).flatMap((ref) => changeTo(ref) ?? []);
      const changes = this.fieldChanges.get(binding) ?? new Map<string, Node[]>();
      this.fieldChanges.set(binding, changes);
      changes.set(field, writes);
    }
    if (!writes?.length) return undefined;
    // Collection additions are cumulative. Scalar assignments replace earlier values
    // only when the write and the read are on the same straight-line path.
    if (!writes.some((write) => write.type === 'assignment_expression')) {
      if (!field) return undefined;
      return this.remember(this.known, writes, () => this.distinct(writes!.flatMap((write) => this.written(write)))) ?? [];
    }
    let replaces = false;
    const values: Shape[] = [];
    for (const write of writes) {
      if (enclosingFunction(write) === enclosingFunction(read)) {
        if (write.end > read.start) continue;
        const block = write.parent?.parent;
        if (write.type === 'assignment_expression' && block?.type === 'block' && block.start <= read.start && read.end <= block.end) {
          values.length = 0;
          replaces = true;
        }
      }
      values.push(...this.written(write));
    }
    if (!replaces) {
      const initial = field ? this.evaluate(read.child('value')).flatMap((shape) => this.member(shape, read.child('field')!.text)) : this.evaluate(binding.value);
      values.push(...initial);
    }
    return this.distinct(values);
  }

  /** Where a value from a field could not be followed: what the field can hold, going by its type or by all that the file stores in it. */
  private orStored(shapes: Shape[], key: string | undefined): Shape[] {
    if (!key) return shapes;
    const typed = this.shapeOfType(this.fieldTypes.get(key));
    if (typed) return [typed];
    this.storedValues ??= this.collectStoredValues();
    const stored = (this.storedValues.get(key) ?? []).flatMap((evaluate) => evaluate());
    if (stored.length === 0) return shapes;
    const hints = shapes.flatMap((shape) => (shape.kind === 'unknown' ? shape.hints : []));
    return stored.map((shape) => (shape.kind === 'unknown' ? { ...shape, hints: [...shape.hints, ...hints] } : shape));
  }

  private collectStoredValues(): Map<string, (() => Shape[])[]> {
    const values = new Map<string, (() => Shape[])[]>();
    for (const write of this.fieldWrites) {
      const target = write.child('left') ?? methodOf(write)?.receiver;
      if (target) {
        const key = this.fieldBehind(target);
        if (key) append(values, key, () => this.written(write));
        continue;
      }
      const isCall = write.type === 'call_expression';
      const type = nameOfType(write.child(isCall ? 'function' : 'name'));
      const fields = isCall ? argumentsOf(write).map((argument, index): [string, Node] => [`${index}`, argument]) : fieldsOf(write);
      for (const [field, value] of fields) append(values, `${type}.${field}`, () => this.evaluate(value));
    }
    return values;
  }

  /** What an assignment or a call like `list.push(value)` puts in its target. */
  private written(change: Node): Shape[] {
    if (change.type === 'assignment_expression') return this.evaluate(change.child('right'));
    const args = argumentsOf(change);
    return args.length === 2 ? [{ kind: 'tuple', items: args }] : this.evaluate(args[0]);
  }

  /** The field that `self.list.lock().unwrap()[0]` is a part of, also when `self.list.lock().unwrap()` is in a variable. */
  private fieldBehind(target: Node, depth = 0): string | undefined {
    if (depth >= MAX_DEPTH) {
      this.limited = true;
      return undefined;
    }
    const holder = holderOf(target);
    if (holder.type === 'field_expression') return this.fieldKey(holder);
    const binding = holder.type === 'identifier' ? this.bindingOf(holder) : undefined;
    if (!binding?.value || binding.value.end > binding.from) return undefined;
    return binding.field ?? (binding.steps.length === 0 ? this.fieldBehind(binding.value, depth + 1) : undefined);
  }

  private member(shape: Shape, step: string): Shape[] {
    const isPosition = /^\d+$/.test(step);
    if (shape.kind === 'tuple') {
      if (isPosition) return this.itemOf(shape.items[Number(step)]);
      return this.itemOf(shape.items.at(-1)).flatMap((item) => this.member(item, step)); // `map[key].field`
    }
    // `for (key, data) in map`, where only the type of `map` is known.
    if (isPosition && shape.kind !== 'struct' && shape.kind !== 'unknown') return [shape];
    switch (shape.kind) {
      case 'replacement':
      case 'hash':
        return [shape]; // `get_latest_blockhash_with_commitment()?.0`
      case 'nonceVersions':
        return /^(Current|Legacy)$/.test(step) ? [{ kind: 'nonceState', sources: shape.sources }] : [];
      case 'nonceState':
        return step === 'Initialized' ? [{ kind: 'nonceData', sources: shape.sources }] : [];
      case 'nonceData':
        if (step === 'durable_nonce') return [{ kind: 'durableNonce', sources: shape.sources }];
        return step === 'blockhash' ? [{ kind: 'hash', flags: NONCE, sources: shape.sources }] : [];
      case 'nonceAccount':
      case 'durableNonce':
        return [];
      case 'struct':
        return this.evaluate(fieldsOf(shape.node).find(([name]) => name === step)?.[1]);
      case 'unknown':
        return [{ kind: 'unknown', hints: [...shape.hints, step] }];
    }
  }

  private itemOf(item: Node | Shape[] | undefined): Shape[] {
    return Array.isArray(item) ? item : this.evaluate(item);
  }

  private evaluateBinding(binding: Binding): Shape[] {
    const found = this.remember(this.known, binding, (): Shape[] => {
      const typed = this.shapeOfType(binding.type);
      if (typed) return [typed];

      let shapes = this.evaluate(binding.value);
      for (const step of binding.steps) shapes = shapes.flatMap((shape) => this.member(shape, step));
      if (!shapes.some(isFollowed)) shapes = this.orStored(shapes, binding.field);
      const changes = this.referencesTo(binding).flatMap((reference) => changeTo(reference) ?? []);
      shapes = [...shapes, ...changes.flatMap((change) => this.written(change))];
      if (shapes.length === 0) {
        const param = binding.param && binding.steps.length === 0 ? { param: binding.param } : {};
        return [{ kind: 'unknown', hints: [binding.name], ...param }];
      }
      // `let nonce_hash = load()?`: the variable's own name says what an opaque call returned.
      return this.distinct(shapes).map((shape) => (shape.kind === 'unknown' ? { ...shape, hints: [binding.name, ...shape.hints] } : shape));
    });
    return found ?? [];
  }

  private shapeOfType(type: Node | undefined): Shape | undefined {
    if (!type) return undefined;
    const path = this.pathOf(contentOf(type));
    if (this.isReplacement(path)) return { kind: 'replacement' };
    if (!this.isNonceState(path)) return undefined;
    const kinds: Record<string, 'nonceVersions' | 'nonceState' | 'nonceData' | 'durableNonce'> = {
      Versions: 'nonceVersions',
      State: 'nonceState',
      Data: 'nonceData',
      DurableNonce: 'durableNonce',
    };
    const kind = kinds[path.at(-1)!];
    return kind && { kind, sources: [] };
  }

  private evaluateCall(call: Node): Shape[] {
    const args = argumentsOf(call);
    const method = methodOf(call);
    if (method) return this.evaluateMethod(call, method.receiver, method.name, args);

    const path = this.pathOf(call.child('function'));
    if (this.isReplacement(path)) return [{ kind: 'replacement' }];
    if (path.at(-2) === 'Hash' && path.at(-1) === 'from_str' && args[0]) return this.evaluate(args[0]);
    const nonceUtil = this.nonceUtility(path);
    if (nonceUtil === 'fetch') return [{ kind: 'nonceAccount', sources: [call] }];
    if (nonceUtil === 'data') return [{ kind: 'nonceData', sources: [call, ...sourcesOf(this.evaluate(args[0]))] }];
    if (nonceUtil === 'state') return [{ kind: 'nonceState', sources: [call, ...sourcesOf(this.evaluate(args[0]))] }];
    if (RECENT_BLOCKHASH_METHOD.test(path.at(-1) ?? '')) return [{ kind: 'hash', flags: RECENT, sources: [] }];
    if (path.at(-2) === 'DurableNonce') return [{ kind: 'durableNonce', sources: [] }];
    // `Data::new(authority, durable_nonce, fee)`, as in tests that build an account.
    if (path.at(-2) === 'Data' && /^(new|default)$/.test(path.at(-1)!) && this.isNonceState(path.slice(0, -1))) return [{ kind: 'nonceData', sources: [] }];
    if (TRANSPARENT_FUNCTION.test(path.length > 1 ? path.slice(-2).join('::') : path[0]!)) return this.evaluate(args[0]);

    const deserialized = this.shapeOfType(call.child('function')?.child('type_arguments')?.children[0]);
    if (deserialized) return [deserialized];

    return this.evaluateFunction(this.functionAt(call), args) ?? [{ kind: 'unknown', hints: path.slice(-2) }];
  }

  private evaluateMethod(call: Node, receiver: Node, name: string, args: Node[]): Shape[] {
    if (TRANSPARENT_METHODS.has(name) || name === 'parse') return this.evaluate(receiver);
    if (FALLBACK_METHODS.has(name)) return [...this.evaluate(receiver), ...this.evaluate(args[0])];
    if (MAPPING_METHODS.has(name)) {
      const mapper = args.at(-1);
      if (mapper?.type === 'closure_expression') return [...this.evaluate(mapper), ...(args.length > 1 ? this.evaluate(args[0]) : [])];
      const util = this.nonceUtility(this.pathOf(mapper));
      if (util === 'data') return [{ kind: 'nonceData', sources: sourcesOf(this.evaluate(receiver)) }];
      const mapped = this.evaluateFunction(this.functionNamed(mapper), [receiver]);
      if (mapped) return mapped;
      // `.map(Data::blockhash)`, or a conversion like `.map(Some)`.
      return this.evaluate(receiver).flatMap((shape) => {
        const result = resultOf(shape, segments(mapper).at(-1) ?? '');
        return result.length > 0 ? result : [shape];
      });
    }
    if (RECENT_BLOCKHASH_METHOD.test(name)) return [{ kind: 'hash', flags: RECENT, sources: [] }];

    const returned = this.evaluateFunction(this.functionAt(call), args);
    if (returned) return returned;
    if (ACCESS_METHODS.has(name)) return this.evaluate(receiver);
    if (name === 'enumerate') return [{ kind: 'tuple', items: [[], receiver] }];
    if (name === 'zip') return [{ kind: 'tuple', items: [receiver, ...args] }];
    return this.evaluate(receiver).flatMap((shape) => resultOf(shape, name));
  }

  /** What a function returns, or nothing if there is no function. */
  private evaluateFunction(fn: Node | undefined, args: Node[]): Shape[] | undefined {
    if (!fn) return undefined;
    if (this.active.has(fn)) return this.cut([]);
    this.active.add(fn);
    try {
      const shapes = returnsOf(fn)
        .flatMap((value) => this.evaluate(value))
        .flatMap((shape) => (shape.kind === 'unknown' && shape.param?.fn === fn ? this.evaluate(args[shape.param.index]) : [shape]));
      const hints = [nameOf(fn) ?? []].flat();
      if (shapes.length === 0) return [{ kind: 'unknown', hints }];
      return shapes.map((shape) => (shape.kind === 'unknown' ? { ...shape, hints: [...hints, ...shape.hints] } : shape));
    } finally {
      this.active.delete(fn);
    }
  }

  // ---- Lifetimes -------------------------------------------------------------------------------

  /** An explicit signing hash replaces a provisional field before it reaches the wire. */
  private replacedBeforeUse(value: Node): boolean {
    const assignment = value.parent;
    if (assignment?.type !== 'assignment_expression') return false;
    const left = assignment.child('left');
    if (left?.type !== 'field_expression') return false;
    let receiver = left.child('value')!;
    if (receiver.type === 'field_expression' && receiver.child('field')?.text === 'message') receiver = receiver.child('value')!;
    const binding = receiver.type === 'identifier' && this.bindingOf(receiver);
    if (!binding) return false;
    const next = this.referencesTo(binding).find((use) => use.start > assignment.end);
    if (!next || ancestor(next, (n) => n.type === 'block') !== ancestor(value, (n) => n.type === 'block')) return false;
    const arg = outermost(next);
    const call = arg.parent?.type === 'arguments' && arg.parent.parent;
    const hash = this.blockhashSetOn(next) ?? (call && argumentsOf(call)[1] === arg ? this.blockhashArgument(call) : undefined);
    if (!hash) return false;
    const shapes = this.evaluate(hash);
    return shapes.length > 0 && shapes.every((shape) => shape.kind === 'hash' && shape.flags === RECENT);
  }

  /**
   * What an expression means when it is used as a transaction's blockhash.
   *
   * Only a blockhash fits in that slot, so a value called "nonce" there is a durable nonce. Except next to
   * a replacement program: its own nonce goes into the message that is signed offline and verified onchain.
   */
  asBlockhash(node: Node | undefined): Lifetime & { params: Parameter[] } {
    const lifetime = { flags: 0, sources: [] as Node[], params: [] as Parameter[] };
    if (node && this.replacedBeforeUse(node)) return lifetime;
    for (const shape of this.evaluate(node).flatMap((value) => this.contentsOf(value))) {
      if (shape.kind === 'hash') {
        lifetime.flags |= shape.flags;
        lifetime.sources.push(...shape.sources);
      } else if (shape.kind === 'unknown') {
        // In `hash_or_nonce.recent_blockhash` the last name says which of the two it is.
        const named = shape.hints.some(mentionsNonce) && !hasWord(shape.hints.at(-1)!, /^recent$/);
        if (named) lifetime.flags |= NONCE;
        else if (shape.hints.some((hint) => /^(fresh|recent)_?(block_?)?hash$/i.test(hint) || hasWord(hint, /^latest$/))) lifetime.flags |= RECENT;
        else if (shape.param) lifetime.params.push(shape.param);
      } else if ('sources' in shape) {
        lifetime.flags |= NONCE;
        lifetime.sources.push(...shape.sources);
      }
    }
    return lifetime;
  }

  /** Whether a value was read from a nonce account, as opposed to being called a nonce. */
  isStoredNonce(node: Node | undefined): boolean {
    return this.evaluate(node).some((shape) => shape.kind === 'hash' && (shape.flags & NONCE) !== 0);
  }

  /** What an entry of a map holds: `map.get(key)` is the entry's value. */
  private contentsOf(shape: Shape): Shape[] {
    return shape.kind === 'tuple' ? this.itemOf(shape.items.at(-1)).flatMap((item) => this.contentsOf(item)) : [shape];
  }

  /** Whether a value is a nonce, judging by where it was read or, failing that, by what it is called. */
  private isNonceValue(node: Node): boolean {
    if (this.isStoredNonce(node)) return true;
    return this.evaluate(node).some((shape) => shape.kind === 'unknown' && namesNonceValue(shape.hints));
  }

  /** `Message::new_with_nonce(instructions, payer, nonce_account, nonce_authority)`. */
  prependsAdvance(call: Node): boolean {
    const path = this.pathOf(call.child('function'));
    return path.at(-1) === 'new_with_nonce' && MESSAGE_TYPE.test(path.at(-2) ?? '') && argumentsOf(call).length === 4 && this.isSolanaType(path);
  }

  /** The argument a call uses as the transaction's blockhash, if it takes one. */
  blockhashArgument(call: Node): Node | undefined {
    const args = argumentsOf(call);
    const method = methodOf(call);
    if (method) {
      if (SIGN_METHOD.test(method.name) && args.length >= 2 && this.isTransaction(method.receiver)) return args.at(-1);
      return /^(set_recent_blockhash|lifetime_specifier)$/.test(method.name) ? args[0] : undefined;
    }
    const path = this.pathOf(call.child('function'));
    const [type, name] = path.slice(-2);
    if (type === undefined || name === undefined || !this.isSolanaType(path)) return undefined;
    if (TRANSACTION_TYPE.test(type)) {
      if (SIGN_METHOD.test(name) && args.length >= 3) return args.at(-1);
      if (name === 'new_signed_with_payer') return args[3];
      if (name === 'new' && args.length === 3) return args[2];
      if (name === 'new_with_compiled_instructions') return args[2];
    }
    if (MESSAGE_TYPE.test(type)) {
      if (name === 'new' && args.length === 5 && path.at(-3) === 'v1') return args[2];
      if (name === 'new_with_blockhash' || name === 'try_compile_with_config') return args[2];
      if (name === 'try_compile' && args.length >= 3) return args.at(-1);
      if (name === 'new_with_compiled_instructions') return args[4];
    }
    return undefined;
  }

  /** Signers of other schemes also have `sign(message, nonce)`, so the receiver must be a Solana transaction. */
  private isTransaction(node: Node): boolean {
    const inner = unwrapped(node);
    if (inner) return this.isTransaction(inner);
    if (node.type === 'identifier') {
      const type = this.typeOf(this.bindingOf(node));
      if (type) return TRANSACTION_TYPE.test(type.at(-1)!) && this.isSolanaType([...type, 'sign']);
    }
    const name = node.type === 'field_expression' ? node.child('field')!.text : node.text;
    return /^(identifier|field_expression)$/.test(node.type) && hasWord(name, /^(tx|txn|txs|transaction)$/) && this.usesSolana;
  }

  /** The path of a binding's type, from its annotation or from a constructor call like `Transaction::new_unsigned(..)`. */
  private typeOf(binding: Binding | undefined): string[] | undefined {
    if (binding?.type) {
      const path = this.pathOf(binding.type.type === 'reference_type' ? binding.type.child('type') : binding.type);
      return path.length > 0 ? path : undefined;
    }
    const value = binding?.value && binding.steps.length === 0 ? innermost(binding.value) : undefined;
    if (value?.type !== 'call_expression' || methodOf(value)) return undefined;
    const owner = this.pathOf(value.child('function')).slice(0, -1);
    return TRANSACTION_TYPE.test(owner.at(-1) ?? '') ? owner : undefined;
  }

  /** The lifetime of a transaction or message expression, including signing calls made on it. */
  lifetimeOf(node: Node | undefined): Lifetime {
    if (!node) return none();
    if (this.active.has(node) || this.isExhausted()) return this.cut(none());
    this.active.add(node);
    this.depth++;
    try {
      const inner = unwrapped(node);
      if (inner) return this.lifetimeOf(inner);
      if (node.type === 'call_expression') {
        const method = methodOf(node);
        if (method && TRANSPARENT_METHODS.has(method.name)) return this.lifetimeOf(method.receiver);
        const explicit = this.blockhashArgument(node);
        if (explicit) return this.asBlockhash(explicit);
        if (this.prependsAdvance(node)) return none();
        const fn = this.functionAt(node);
        if (fn) return merge(...returnsOf(fn).map((value) => this.lifetimeOf(value)));
        return merge(...argumentsOf(node).map((argument) => this.lifetimeOf(argument)));
      }
      if (node.type === 'field_expression' && node.child('field')!.text === 'message') return this.lifetimeOf(node.child('value'));
      if (node.type !== 'identifier') return none();
      const binding = this.bindingOf(node);
      return binding ? this.lifetimeOfBinding(binding) : none();
    } finally {
      this.depth--;
      this.active.delete(node);
    }
  }

  private lifetimeOfBinding(binding: Binding): Lifetime {
    const lifetime = this.remember(this.lifetimes, binding, () => {
      const hashes = this.referencesTo(binding).flatMap((reference) => this.blockhashSetOn(reference) ?? []);
      const initial = this.lifetimeOf(binding.value);
      return merge(initial, ...hashes.map((hash) => this.asBlockhash(hash)));
    });
    return lifetime ?? none();
  }

  /** The hash in `tx.sign(&signers, hash)` or `tx.message.recent_blockhash = hash`, given `tx`. */
  private blockhashSetOn(transaction: Node): Node | undefined {
    let node = transaction;
    const arg = outermost(transaction);
    const call = arg.parent?.type === 'arguments' && arg.parent.parent;
    if (call && argumentsOf(call)[0] === arg && SIGN_METHOD.test(this.pathOf(call.child('function')).at(-1) ?? '')) {
      return this.blockhashArgument(call);
    }
    while (node.parent?.type === 'field_expression' && node.field === 'value') {
      const access = node.parent;
      const field = access.child('field')!.text;
      if (field === 'recent_blockhash' || field === 'lifetime_specifier') {
        return access.parent?.type === 'assignment_expression' && access.field === 'left' ? access.parent.child('right') : undefined;
      }
      if (access.parent?.type === 'call_expression' && access.field === 'function') return this.blockhashArgument(access.parent);
      if (field !== 'message') return undefined;
      node = access;
    }
    return undefined;
  }

  /**
   * Follows an instruction forward to the transactions that carry it.
   *
   * @returns their combined lifetime; whether the instruction can be instruction 0 in any of them, which is
   *   only ruled out where something is seen to go in front of it, not where the trail is lost; and whether
   *   it is executed by another program instead (a CPI never sets a transaction's lifetime)
   */
  carrierOf(instruction: Node): { lifetime: Lifetime; leads: boolean; cpi: boolean } {
    const found: Lifetime[] = [];
    const visited = new Set<Node>();
    let leads = false;
    let cpi = false;

    let depth = 0;
    const follow = (value: Node, first: boolean): void => {
      if (!first) return;
      if (depth >= 128 || visited.size >= MAX_STEPS) {
        this.limited = true;
        return;
      }
      depth++;
      try {
        visit(value, first);
      } finally {
        depth--;
      }
    };
    const visit = (value: Node, first: boolean): void => {
      const node = outermost(value);
      if (visited.has(node)) return;
      visited.add(node);
      const { parent } = node;
      if (!parent) return;

      switch (parent.type) {
        case 'macro_arguments':
          return isLogged(node) ? undefined : follow(parent.parent!, first && parent.children[0] === node);
        case 'array_expression':
          return follow(parent, first && parent.children[0] === node);
        case 'arguments':
          return followArgument(parent.parent!, node, first);
        case 'let_declaration': {
          return followBinding(this.bindingAfter(parent), first);
        }
        case 'assignment_expression': {
          const left = parent.child('left');
          return followBinding(left?.type === 'identifier' ? this.bindingOf(left) : undefined, first);
        }
        case 'else_clause':
        case 'match_block':
          return follow(parent.parent!, first);
        case 'if_expression':
        case 'match_arm':
          if (node.field === 'consequence' || node.field === 'value') follow(parent, first);
          return;
        case 'block':
        case 'expression_statement': {
          if (tailOf(blockOf(node)) !== node) return;
          const block = blockOf(node);
          return block.parent?.type === 'function_item' ? followReturn(block.parent, first) : follow(block, first);
        }
        case 'return_expression': {
          const fn = ancestor(node, (candidate) => candidate.type === 'function_item');
          return fn ? followReturn(fn, first) : undefined;
        }
        case 'field_expression': {
          // `list.into_iter().chain(rest)`; anything else reads from the list or adds to it.
          const method = methodOn(node);
          if (method && LIST_ADAPTER.test(method.name)) follow(method.call, first);
          return;
        }
      }
      leads ||= first;
    };

    const followReturn = (fn: Node, first: boolean): void => {
      const calls = this.callsTo(fn);
      for (const call of calls) follow(call, first);
      if (calls.length === 0) leads ||= first;
    };

    const followArgument = (call: Node, argument: Node, first: boolean): void => {
      const args = argumentsOf(call);
      const method = methodOf(call);
      const path = method ? [] : this.pathOf(call.child('function'));
      const name = method?.name ?? path.at(-1) ?? '';

      if (/^invoke(_signed)?(_unchecked)?$/.test(name)) {
        cpi = true;
        return;
      }
      if (isInsertion(call)) {
        const binding = this.listAt(method!.receiver);
        const atFront = isInsertion(call, true) || (name !== 'insert' && first && this.startsEmpty(binding, call));
        return followBinding(binding, atFront);
      }

      if (name === 'chain' && method) return follow(call, false);

      if (this.prependsAdvance(call)) return;
      const explicit = this.blockhashArgument(call);
      if (explicit && explicit !== argument) {
        leads ||= first;
        found.push(this.asBlockhash(explicit));
      } else if (first && /Message|Transaction/.test(path.at(-2) ?? '') &&
          args.some((other) => other !== argument && this.isNonceValue(other))) {
        // A custom SDK constructor may take the hash in a nonstandard position.
        found.push({ flags: NONCE, sources: [] });
      }
      const fn = this.functionAt(call);
      if (fn) {
        const parameter = this.parametersOf(fn)[args.indexOf(argument)];
        const name = parameter && patternOf(parameter)?.text;
        const binding = (this.bindings.get(name ?? '') ?? []).find((candidate) => candidate.param?.fn === fn);
        return followBinding(binding, first);
      }
      const type = path.at(-2) ?? '';
      if (TRANSPARENT_FUNCTION.test(path.slice(-2).join('::'))) return follow(call, first);
      leads ||= first;
      if (TRANSACTION_TYPE.test(type) || MESSAGE_TYPE.test(type)) follow(call, first);
    };

    const followBinding = (binding: Binding | undefined, first: boolean): void => {
      if (!first) return;
      const references = binding ? this.referencesTo(binding) : [];
      if (references.length === 0) leads ||= first;
      // What is put in front of it later, through whichever name of the list.
      const list = references[0] && this.listAt(references[0]);
      const inFront = ((list && this.insertions.get(list)) ?? []).filter((call) => isInsertion(call, true) && call.start > instruction.end);
      for (const reference of references) {
        if (alwaysBefore(inFront.filter((call) => call.end <= reference.start), reference, instruction)) continue;
        const set = this.blockhashSetOn(reference);
        if (set) found.push(this.asBlockhash(set));
        follow(reference, first);
      }
    };

    follow(instruction, true);
    return { lifetime: merge(...found), leads, cpi };
  }

  private bindingAfter(declaration: Node): Binding | undefined {
    let pattern = declaration.child('pattern');
    while (pattern && pattern.type === 'mut_pattern') pattern = pattern.children.at(-1);
    return (this.bindings.get(pattern?.text ?? '') ?? []).find((binding) => binding.from === declaration.end);
  }

  /** Whether there may be nothing in a list yet when `call` adds to it. A caller's `&mut Vec` is often handed over empty. */
  private startsEmpty(list: Binding | undefined, call: Node): boolean {
    if (!list || alwaysBefore((this.insertions.get(list) ?? []).filter((earlier) => earlier.start < call.start), call)) return false;
    return (list.param !== undefined && list.type?.type === 'reference_type') || this.mayBeEmpty(list.value);
  }

  /** Whether the code shows that a new list has no elements on some path. */
  private mayBeEmpty(list: Node | undefined): boolean {
    const value = list && innermost(list);
    switch (value?.type) {
      case 'macro_invocation':
        return (value.children.find((child) => child.type === 'macro_arguments')?.children.length ?? 0) === 0;
      case 'call_expression':
        return /^(new|with_capacity|default)$/.test(this.pathOf(value.child('function')).at(-1) ?? '');
      case 'block':
        return this.mayBeEmpty(tailOf(value));
      case 'if_expression':
        return this.mayBeEmpty(value.child('consequence')) || this.mayBeEmpty(value.child('alternative')?.children.at(-1));
      case 'match_expression':
        return (value.child('body')?.children ?? []).some((arm) => this.mayBeEmpty(arm.child('value')));
      default:
        return false;
    }
  }

  /**
   * Whether a fetched nonce account is used for more than inspection: its hash is read outside a log
   * macro, or the account is handed on.
   */
  isNonceValueUsed(fetch: Node): boolean {
    const visited = new Set<Node>();
    const used = (value: Node): boolean => {
      const node = outermost(value);
      if (visited.has(node) || !node.parent) return false;
      if (visited.size >= 256) {
        this.limited = true;
        return false;
      }
      visited.add(node);
      const { parent } = node;
      switch (parent.type) {
        case 'let_declaration': {
          const binding = this.bindingAfter(parent);
          return binding !== undefined && this.referencesTo(binding).some(used);
        }
        case 'arguments': {
          const call = parent.parent!;
          return this.nonceUtility(this.pathOf(call.child('function'))) ? used(call) : true;
        }
        case 'field_expression': {
          const call = parent.parent;
          if (call?.type !== 'call_expression') return parent.child('field')!.text === 'blockhash' && !isLogged(parent);
          const name = parent.child('field')!.text;
          if (MAPPING_METHODS.has(name)) return used(call);
          return name === 'blockhash' && !isLogged(call);
        }
        case 'macro_arguments':
        case 'expression_statement':
        case 'binary_expression':
          return false;
        case 'match_expression':
        case 'let_condition':
          return [...this.bindings.values()].flat().some((binding) => binding.value === node && this.referencesTo(binding).some(used));
        default:
          return true;
      }
    };
    return used(fetch);
  }
}

// ---- Syntax helpers ------------------------------------------------------------------------------

/** The segments of a path expression or type, without generic arguments. */
export function segments(node: Node | undefined): string[] {
  switch (node?.type) {
    case undefined:
      return [];
    case 'identifier':
    case 'type_identifier':
    case 'field_identifier':
    case 'primitive_type':
    case 'self':
    case 'super':
    case 'crate':
      return [node.text];
    case 'scoped_identifier':
    case 'scoped_type_identifier':
      return [...segments(node.child('path')), ...segments(node.child('name'))];
    case 'generic_type':
      return segments(node.child('type'));
    case 'generic_function':
      return segments(node.child('function'));
    default:
      return [];
  }
}

/** The type inside `&T`, `Option<T>`, `Box<T>`, `[T]`, `HashMap<_, T>` and the like. */
function contentOf(type: Node | undefined): Node | undefined {
  switch (type?.type) {
    case 'reference_type':
      return contentOf(type.child('type'));
    case 'array_type':
      return contentOf(type.child('element'));
    case 'generic_type': {
      const name = segments(type).at(-1)!;
      const position = MAP_TYPE.test(name) ? 1 : CONTAINER_TYPE.test(name) ? 0 : undefined;
      if (position === undefined) return type;
      return contentOf(type.child('type_arguments')?.children.filter((argument) => argument.type !== 'lifetime')[position]);
    }
    default:
      return type;
  }
}

/** The names and values in `Type { field: value, shorthand }`. */
function fieldsOf(struct: Node): [string, Node][] {
  return (struct.child('body')?.children ?? []).flatMap((field): [string, Node][] => {
    if (field.type === 'shorthand_field_initializer') return [[field.text, field.children[0]!]];
    return field.type === 'field_initializer' ? [[field.child('field')!.text, field.child('value')!]] : [];
  });
}

/** The name of a type without its path, reference or container, and with `Self` resolved. */
function nameOfType(type: Node | undefined): string | undefined {
  const name = segments(contentOf(type)).at(-1);
  return name === 'Self' ? implementedType(type!) : name;
}

/** The type whose `impl` a node is in. */
function implementedType(node: Node): string | undefined {
  return nameOfType(ancestor(node, (candidate) => candidate.type === 'impl_item')?.child('type'));
}

/** What a function is a member of: a type, a trait or an inline module. */
function ownerOf(fn: Node): { name: string | undefined; isType: boolean } | undefined {
  const owner = ancestor(fn, (candidate) => /^(impl|trait|mod)_item$/.test(candidate.type));
  if (!owner) return undefined;
  if (owner.type === 'impl_item') return { name: implementedType(fn), isType: true };
  return { name: owner.child('name')!.text, isType: owner.type === 'trait_item' };
}

/** A function's own name, or that of the variable holding a closure. */
function nameOf(fn: Node): string | undefined {
  if (fn.type !== 'closure_expression') return fn.child('name')!.text;
  const declaration = outermost(fn).parent;
  const pattern = declaration?.type === 'let_declaration' ? declaration.child('pattern') : undefined;
  return pattern && (pattern.type === 'mut_pattern' ? pattern.children.at(-1)! : pattern).text;
}

const takesSelf = (fn: Node): boolean => (fn.child('parameters')?.children ?? []).some((child) => child.type === 'self_parameter');

const patternOf = (parameter: Node): Node | undefined => (parameter.type === 'parameter' ? parameter.child('pattern') : parameter);

const only = <T>(candidates: T[]): T | undefined => (candidates.length === 1 ? candidates[0] : undefined);

export function argumentsOf(call: Node): Node[] {
  return (call.child('arguments')?.children ?? []).filter((child) => child.type !== 'attribute_item');
}

/** Receiver and name of a method call. */
export function methodOf(call: Node): { receiver: Node; name: string } | undefined {
  if (call.type !== 'call_expression') return undefined;
  let callee = call.child('function');
  if (callee?.type === 'generic_function') callee = callee.child('function');
  if (callee?.type !== 'field_expression') return undefined;
  return { receiver: callee.child('value')!, name: callee.child('field')!.text };
}

/** The expression inside `&x`, `*x`, `(x)`, `x?`, `x.await` or `x as T`. */
function unwrapped(node: Node): Node | undefined {
  switch (node.type) {
    case 'reference_expression':
    case 'type_cast_expression':
      return node.child('value');
    case 'parenthesized_expression':
    case 'try_expression':
    case 'await_expression':
    case 'unary_expression':
      return node.children.at(-1);
    default:
      return undefined;
  }
}

/** The method call that a value is the receiver of. */
function methodOn(receiver: Node): { call: Node; name: string } | undefined {
  const access = receiver.parent;
  if (access?.type !== 'field_expression' || receiver.field !== 'value' || access.field !== 'function') return undefined;
  const callee = access.parent!;
  return { call: callee.type === 'generic_function' ? callee.parent! : callee, name: access.child('field')!.text };
}

/** Strips wrappers and value-preserving method calls from the outside in. */
function innermost(node: Node): Node {
  for (;;) {
    const inner = unwrapped(node);
    const method = methodOf(node);
    if (inner) node = inner;
    else if (method && TRANSPARENT_METHODS.has(method.name)) node = method.receiver;
    else return node;
  }
}

/** The outermost expression with the same value, looking through `&`, `?` and calls like `.clone()`. */
function outermost(node: Node): Node {
  for (;;) {
    const method = methodOn(node);
    if (method && TRANSPARENT_METHODS.has(method.name)) node = method.call;
    else if (node.parent && unwrapped(node.parent) === node) node = node.parent;
    else return node;
  }
}

/** The variable or field that `list.lock().unwrap()[0]` is a part of. */
function holderOf(node: Node): Node {
  for (;;) {
    node = innermost(node);
    const method = methodOf(node);
    if (node.type === 'index_expression') node = node.children[0]!;
    else if (method && ACCESS_METHODS.has(method.name)) node = method.receiver;
    else return node;
  }
}

/** The whole of an expression like `list.lock().unwrap()[0]`, given the variable or field that it starts from. */
function placeFrom(use: Node): Node {
  let node = outermost(use);
  for (;;) {
    const method = methodOn(node);
    if (method && ACCESS_METHODS.has(method.name) && !ADDING_METHODS.has(method.name)) node = outermost(method.call);
    else if (node.parent?.type === 'index_expression' && node.parent.children[0] === node) node = outermost(node.parent);
    else return node;
  }
}

/** The assignment or call like `list.push(value)` that changes what a variable or field holds, given one use of it. */
function changeTo(use: Node): Node | undefined {
  const place = placeFrom(use);
  const method = methodOn(place);
  if (method && ADDING_METHODS.has(method.name)) return method.call;
  return place.parent?.type === 'assignment_expression' && place.field === 'left' ? place.parent : undefined;
}

/** `list.push(x)`, `list.extend(xs)`, `list.insert(i, x)` and the like; or only those that put `x` in front. */
function isInsertion(call: Node, inFront = false): boolean {
  const name = methodOf(call)?.name ?? '';
  if (name === 'push_front' || (name === 'insert' && argumentsOf(call)[0]?.text === '0')) return true;
  return !inFront && /^(push|push_back|insert|extend|extend_from_slice|append)$/.test(name);
}

/** The parts of an expression of which only one runs, and whether one always does. */
function branchesOf(node: Node): { branches: (Node | undefined)[]; oneRuns: boolean } {
  if (node.type === 'if_expression') {
    const alternative = node.child('alternative');
    return { branches: [node.child('consequence'), alternative], oneRuns: alternative !== undefined };
  }
  return node.type === 'match_block' ? { branches: node.children, oneRuns: true } : { branches: [], oneRuns: false };
}

/**
 * Whether at least one of `earlier` has run on every path that leads to `later`. An instruction that is only
 * sometimes added in front of another does not keep that one from being the first.
 *
 * Loops and closures count as running: `for ix in setup { list.push(ix) }`.
 *
 * @param given something else that is known to have run
 */
function alwaysBefore(earlier: readonly Node[], later: Node, given: Node = later): boolean {
  const covered = new Set<Node>();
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

const isWithin = (node: Node, container: Node): boolean => node.start >= container.start && node.end <= container.end;

export function ancestor(node: Node, matches: (node: Node) => boolean): Node | undefined {
  let current = node.parent;
  while (current && !matches(current)) current = current.parent;
  return current;
}

export const enclosingFunction = (node: Node): Node | undefined => ancestor(node, (candidate) => candidate.type === 'function_item');

/** The value of a block: its last expression, unless a semicolon discards it. */
function tailOf(block: Node): Node | undefined {
  const last = block.children.at(-1);
  if (!last || /_(declaration|item)$/.test(last.type)) return undefined;
  if (last.type !== 'expression_statement') return last;
  return last.text.endsWith(';') ? undefined : last.children[0];
}

const blockOf = (node: Node): Node => (node.parent!.type === 'expression_statement' ? node.parent!.parent! : node.parent!);

function returnsOf(fn: Node): Node[] {
  const body = fn.child('body');
  if (!body) return [];
  const found: Node[] = [];
  const visit = (node: Node): void => {
    if (/^(closure_expression|function_item|async_block)$/.test(node.type)) return;
    if (node.type === 'return_expression' && node.children[0]) found.push(node.children[0]);
    node.children.forEach(visit);
  };
  visit(body);
  const tail = tailOf(body);
  if (tail) found.push(tail);
  return found;
}

const isKnown = (shape: Shape): boolean => shape.kind !== 'unknown';
/** Whether it is clear where a value comes from, if only that it is a parameter. */
const isFollowed = (shape: Shape): boolean => shape.kind !== 'unknown' || shape.param !== undefined;

/** What a method of Solana's nonce types returns. */
function resultOf(shape: Shape, method: string): Shape[] {
  if (shape.kind === 'replacement') return [shape];
  if (shape.kind === 'nonceData' && method === 'blockhash') return [{ kind: 'hash', flags: NONCE, sources: shape.sources }];
  if (shape.kind === 'durableNonce' && method === 'as_hash') return [{ kind: 'hash', flags: NONCE, sources: shape.sources }];
  if (shape.kind === 'nonceVersions' && /^(state|convert_to_current)$/.test(method)) return [{ kind: 'nonceState', sources: shape.sources }];
  return shape.kind === 'unknown' ? [{ kind: 'unknown', hints: [...shape.hints, method] }] : [];
}

function sourcesOf(shapes: Shape[]): Node[] {
  return shapes.flatMap((shape) => ('sources' in shape ? shape.sources : []));
}

export function isLogged(node: Node): boolean {
  const macro = ancestor(node, (candidate) => candidate.type === 'macro_invocation' || candidate.type === 'expression_statement');
  const name = segments(macro?.type === 'macro_invocation' ? macro.child('macro') : undefined).at(-1) ?? '';
  return /^(e?println|e?print|format|dbg|msg|sol_log|log|trace|debug|info|warn|error|assert|assert_eq|assert_ne)$/.test(name);
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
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
