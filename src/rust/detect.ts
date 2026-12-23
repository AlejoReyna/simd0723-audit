import { isSigningPayload, isNonceLifetimeFlag, mentionsNonce } from '../names.ts';
import { advice } from '../rules.ts';
import type { Advice, Analysis, RawFinding } from '../types.ts';
import { ancestor, argumentsOf, enclosingFunction, isLogged, methodOf, Model, NONCE, RECENT, segments } from './model.ts';
import type { Parameter } from './model.ts';
import { createRustParser } from './syntax.ts';
import type { Node } from './syntax.ts';

const CREATES = new Set(['create_nonce_account', 'create_nonce_account_with_seed']);
const MANAGES = new Set(['authorize_nonce_account', 'upgrade_nonce_account']);

/** Modules that export the System Program's instruction builders (or, for `system_program`, Anchor's CPI helpers). */
const SYSTEM_MODULE = /(^|::)(system_instruction|system_program)$|^(solana_\w+|anchor_lang)(::\w+)*$/;

const DETECTS_LIFETIME = new Set([
  'uses_durable_nonce',
  'get_durable_nonce',
  'get_nonce_pubkey_from_instruction',
  'is_advance_nonce_instruction_data',
  'verify_nonce_account',
]);
/** The `--nonce` option of solana-clap-utils. `--nonce-authority` also serves account management, so it is not listed. */
const SIGNING_ARGUMENTS = new Set(['nonce_args', 'nonce_arg']);

const RPC_METHOD = /^(send(_and_confirm)?|simulate|confirm)_(versioned_)?transaction/;
/** Encodes a transaction or message for someone else to sign or send. */
const SERIALIZER = /^(serialize|to_vec|to_string|encode|message_data)$/;

interface Hit {
  node: Node;
  advice: Advice;
  /** Only worth reporting when nothing more specific was found in the same function. */
  weak?: boolean;
}

/** @param sources file contents keyed by path relative to the report base */
export async function auditRust(sources: ReadonlyMap<string, string>): Promise<Analysis> {
  let parse = await createRustParser();
  const analysis: Analysis = { findings: [], malformed: [], tooDeep: [], limited: [], failed: [] };
  for (const [file, text] of sources) {
    try {
      const { root, hasErrors } = parse(text);
      const model = new Model(root);
      analysis.findings.push(...new Detector(file, text, model).run());
      if (model.limited) analysis.limited.push(file);
      if (hasErrors) analysis.malformed.push(file);
    } catch (error) {
      if (error instanceof RangeError) analysis.tooDeep.push(file);
      else analysis.failed.push({ file, reason: String(error) });
      // A WASM parser that was interrupted may no longer be usable for the remaining files.
      parse = await createRustParser();
    }
  }
  return analysis;
}

class Detector {
  private readonly file: string;
  private readonly text: string;
  private readonly model: Model;
  private readonly hits: Hit[] = [];
  private readonly consumed = new Set<Node>();
  private readonly checkedSlots = new Set<Node>();
  private readonly readsState = new Set<Node | undefined>();
  private readonly advances: Node[] = [];
  /** Calls to other functions of that name: a wrapper, or the builder of a home-grown SDK. */
  private readonly foreignAdvances: Node[] = [];
  private readonly fetches: { call: Node; api: string }[] = [];

  constructor(file: string, text: string, model: Model) {
    this.file = file;
    this.text = text;
    this.model = model;
  }

  run(): RawFinding[] {
    this.visit(this.model.root);
    for (const node of this.advances) this.judgeAdvance(node);
    for (const node of this.foreignAdvances) {
      const { lifetime, leads } = this.model.carrierOf(node);
      if (leads && lifetime.flags & NONCE) this.hit(node, advice.advanceFirst);
    }
    for (const { call, api } of this.fetches) {
      const used = this.consumed.has(call) || this.model.isNonceValueUsed(call);
      this.hit(call, used ? advice.fetchesNonceForLifetime(api) : advice.readsNonceAccount(api));
    }
    return this.settle();
  }

  private hit(node: Node, found: Advice, weak = false): void {
    this.hits.push({ node, advice: found, weak });
  }

  private visit(node: Node): void {
    switch (node.type) {
      case 'use_declaration':
      case 'attribute_item':
      case 'inner_attribute_item':
        return;
      case 'call_expression':
        this.checkCall(node);
        break;
      case 'assignment_expression':
        this.checkAssignment(node);
        break;
      case 'struct_expression':
        this.checkStructLiteral(node);
        break;
      case 'struct_item':
      case 'enum_variant':
        this.checkDataType(node);
        break;
      case 'scoped_identifier':
      case 'identifier':
      case 'type_identifier':
      case 'scoped_type_identifier':
        if (this.checkPath(node)) return;
        break;
      case 'if_expression':
        this.checkBranch(node);
        break;
      case 'binary_expression':
        this.checkComparison(node);
        break;
    }
    node.children.forEach((child) => this.visit(child));
  }

  // ---- Paths: constants, enum variants and types -------------------------------------------------

  /** @returns whether the path was recognised, so its inner segments need no further look */
  private checkPath(node: Node): boolean {
    if (!mentionsNonce(node.text) && !this.isImportedNonceType(node)) return false;
    if (/^(pattern|name|field)$/.test(node.field ?? '') && node.type === 'identifier') return false;
    const path = this.model.pathOf(node);
    const name = path.at(-1)!;

    if (path.at(-2) === 'SystemInstruction' && /^\w+NonceAccount$/.test(name)) {
      this.checkSystemInstruction(node, name);
      return true;
    }
    if (name === 'NonceAccount' && path.at(-2) === 'Source') {
      this.hit(node, advice.nonceBlockhashSource('Source::NonceAccount'));
      return true;
    }
    if (name === 'NONCED_TX_MARKER_IX_INDEX') this.hit(node, advice.detectsNonceLifetime(name));
    if (name === 'NONCE_ARG' && this.model.isSolanaPath(path)) this.hit(node, advice.nonceSigningArgs(name));

    // `State::Initialized(..)` and `State::size()` as well as `State` itself.
    const type = this.model.isNonceState(path) ? path : this.model.isNonceState(path.slice(0, -1)) ? path.slice(0, -1) : undefined;
    if (!type) return false;
    this.hitOnce(node, `nonce::${type.at(-1)}`);
    return true;
  }

  private isImportedNonceType(node: Node): boolean {
    const [head] = segments(node);
    return head !== undefined && /^(State|Versions|Data|DurableNonce)$/.test(head) && this.model.isNonceState(this.model.pathOf(node).slice(0, node.type.startsWith('scoped') ? -1 : undefined));
  }

  /** One finding per function: handling nonce state usually names several of its types and variants. */
  private hitOnce(node: Node, api: string): void {
    const fn = enclosingFunction(node);
    if (this.readsState.has(fn)) return;
    this.readsState.add(fn);
    this.hit(node, advice.readsNonceAccount(api));
  }

  private checkSystemInstruction(node: Node, variant: string): void {
    const api = `SystemInstruction::${variant}`;
    if (isPattern(node) || isComparison(node)) {
      this.hit(node, advice.readsNonceAccount(api));
    } else if (variant === 'AdvanceNonceAccount') {
      // Hand-built: Instruction::new_with_bincode(program_id, &SystemInstruction::AdvanceNonceAccount, accounts)
      const builder = ancestor(node, (candidate) => candidate.type === 'call_expression' || candidate.type === 'block');
      const path = builder?.type === 'call_expression' ? this.model.pathOf(builder.child('function')) : [];
      if (builder && path.at(-2) === 'Instruction' && path.at(-1)?.startsWith('new')) this.advances.push(builder);
      else this.hit(node, advice.readsNonceAccount(api));
    } else if (variant === 'WithdrawNonceAccount') {
      this.hit(node, advice.withdrawsNonceAccount(api));
    } else if (variant === 'InitializeNonceAccount') {
      this.hit(node, advice.createsNonceAccount(api));
    } else {
      this.hit(node, advice.managesNonceAccount(api));
    }
  }

  // ---- Calls -----------------------------------------------------------------------------------

  private checkCall(call: Node): void {
    const blockhash = this.model.blockhashArgument(call);
    if (blockhash) this.checkBlockhash(blockhash, call);

    const method = methodOf(call);
    if (method) this.checkMethod(call, method.receiver, method.name);
    else this.checkFunction(call);
  }

  private checkFunction(call: Node): void {
    const path = this.model.pathOf(call.child('function'));
    const name = path.at(-1);
    if (name === undefined) return;
    const args = argumentsOf(call);

    if (this.model.prependsAdvance(call)) {
      // The constructor only inserts instruction zero. The signer supplies the hash.
      const { lifetime } = this.model.carrierOf(call);
      this.hit(call, lifetime.flags & NONCE ? advice.advanceFirst
        : lifetime.flags & RECENT ? advice.advanceWithRecent : advice.advanceUnknownLifetime);
      return;
    }

    if (name.endsWith('_nonce_account') || name === 'create_nonce_account_with_seed') {
      if (!this.isSystemFunction(path)) {
        const isWrapper = this.model.functionAt(call) !== undefined; // followed from the inside
        if (name === 'advance_nonce_account' && !isWrapper && !this.model.isReplacement(path)) this.foreignAdvances.push(call);
        return;
      }
      // The runtime's own processor has a function of this name that takes more.
      if (name === 'advance_nonce_account') {
        if (args.length <= 2) this.advances.push(call);
      } else if (CREATES.has(name)) this.hit(call, advice.createsNonceAccount(name));
      else if (name === 'withdraw_nonce_account') this.hit(call, advice.withdrawsNonceAccount(name));
      else if (MANAGES.has(name)) this.hit(call, advice.managesNonceAccount(name));
      return;
    }

    const utility = this.model.nonceUtility(path);
    if (utility === 'fetch') this.fetches.push({ call, api: `nonce_utils::${name}` });
    else if (utility) this.hit(call, advice.readsNonceAccount(`nonce_utils::${name}`));

    if (path.at(-2) === 'BlockhashQuery') {
      // Without a nonce account this is an ordinary cluster blockhash.
      const fromNonce = name === 'new' ? args[2] !== undefined && args[2].text !== 'None' : name === 'new_from_matches';
      if (fromNonce) this.hit(call, advice.nonceBlockhashSource(`BlockhashQuery::${name}`));
    }
    if (DETECTS_LIFETIME.has(name) && this.model.usesSolana && !this.model.isLocalPath(path)) {
      this.hit(call, name === 'is_advance_nonce_instruction_data' ? advice.readsNonceAccount(name) : advice.detectsNonceLifetime(name));
    }
    if (SIGNING_ARGUMENTS.has(name) && !this.model.isLocalPath(path)) this.hit(call, advice.nonceSigningArgs(name));
    if (SERIALIZER.test(name) && args.some((argument) => this.model.lifetimeOf(argument).flags & NONCE)) {
      this.hit(call, advice.serializesNonceTransaction);
    }
  }

  private checkMethod(call: Node, receiver: Node, name: string): void {
    // A message builder's `.with_nonce(account, authority)`; EVM builders take a single number.
    if (/^with_(durable_)?nonce$/.test(name) && this.model.usesSolana &&
        /builder|message|transaction|^tx$/i.test(receiver.text) &&
        argumentsOf(call).filter((arg) => mentionsNonce(arg.text) && /account|authority|pubkey/i.test(arg.text)).length >= 2) {
      this.hit(call, advice.setsNonceLifetime(name));
    }
    if (DETECTS_LIFETIME.has(name) && this.model.usesSolana && name !== 'verify_nonce_account') {
      this.hit(call, name === 'is_advance_nonce_instruction_data' ? advice.readsNonceAccount(name) : advice.detectsNonceLifetime(name));
    }
    if (SIGNING_ARGUMENTS.has(name)) this.hit(call, advice.nonceSigningArgs(name));
    if (/^(serialize|message_data)$/.test(name) && this.model.lifetimeOf(receiver).flags & NONCE) {
      this.hit(call, advice.serializesNonceTransaction);
    }
    if (name.startsWith('simulate_transaction') && argumentsOf(call).some((argument) => this.model.lifetimeOf(argument).flags & NONCE)) {
      this.hit(call, advice.simulatesNonceTransaction);
    }
  }

  /** The System Program's builders, as opposed to a wrapper of the same name in the audited code. */
  private isSystemFunction(path: string[]): boolean {
    const owner = path.slice(0, -1).join('::');
    if (/(^|::)system_instruction$/.test(owner)) return true;
    if (this.model.isLocalPath(path)) return false;
    if (path.length === 1) return this.model.hasGlob(SYSTEM_MODULE);
    return SYSTEM_MODULE.test(owner);
  }

  private judgeAdvance(node: Node): void {
    const { lifetime, leads, cpi } = this.model.carrierOf(node);
    // Anchor's CPI helper takes a context instead of building an instruction.
    const isCpi = cpi || (node.type === 'call_expression' && this.model.pathOf(node.child('function')).at(-2) === 'system_program');
    if (isCpi || !leads) this.hit(node, advice.advanceNotFirst);
    else if (lifetime.flags & NONCE) this.hit(node, advice.advanceFirst);
    else if (lifetime.flags & RECENT) this.hit(node, advice.advanceWithRecent);
    else this.hit(node, advice.advanceUnknownLifetime);
  }

  // ---- Blockhash slots ---------------------------------------------------------------------------

  private checkAssignment(assignment: Node): void {
    const left = assignment.child('left');
    const right = assignment.child('right');
    if (left?.type !== 'field_expression' || !right) return;
    if (/^(recent_blockhash|lifetime_specifier)$/.test(left.child('field')!.text)) this.checkBlockhash(right, assignment);
  }

  private checkStructLiteral(literal: Node): void {
    for (const field of literal.child('body')?.children ?? []) {
      const name = field.type === 'shorthand_field_initializer' ? field.text : field.child('field')?.text;
      if (name !== 'recent_blockhash' && name !== 'lifetime_specifier') continue;
      const value = field.type === 'shorthand_field_initializer' ? field.children[0] : field.child('value');
      if (value) this.checkBlockhash(value, field);
    }
  }

  /** Reports `slot` if a durable nonce can reach it, and follows parameters out to the callers that pass one. */
  private checkBlockhash(value: Node, slot: Node): void {
    const pending = [{ value, slot }];
    for (const { value, slot } of pending) {
      if (this.checkedSlots.has(slot)) continue;
      this.checkedSlots.add(slot);
      const { flags, sources, params } = this.model.asBlockhash(value);
      if (flags & NONCE) {
        this.hit(slot, advice.nonceAsBlockhash);
        for (const source of sources) this.consumed.add(source);
      }
      pending.push(...params.flatMap((param) => this.argumentsFor(param)));
    }
  }

  private argumentsFor({ fn, index }: Parameter): { value: Node; slot: Node }[] {
    return this.model.callsTo(fn).flatMap((call) => {
      const value = argumentsOf(call)[index];
      return value ? { value, slot: call } : [];
    });
  }

  // ---- Code that expects durable nonces ----------------------------------------------------------

  private checkDataType(item: Node): void {
    if (isAnchorAccounts(item)) return;
    const body = item.child('body');
    if (body?.type !== 'field_declaration_list') return;
    const fields = body.children.flatMap((field) => {
      // A `DurableNonce` is only a value, whatever the field is called.
      if (/\bDurableNonce\b/.test(field.child('type')?.text ?? '')) return 'nonce';
      return field.child('name')?.text ?? [];
    });
    const name = item.child('name')!;
    const hasNonceHash = body.children.some((field) => mentionsNonce(field.child('name')?.text ?? '') && /\bHash\b/.test(field.child('type')?.text ?? ''));
    if (isSigningPayload(name.text, fields, this.model.usesSolana, hasNonceHash)) this.hit(name, advice.noncePayload(name.text));
  }

  private checkBranch(node: Node): void {
    if (!this.model.usesSolana) return;
    const condition = node.child('condition');
    if (!condition || !contains(condition, (child) => child.type === 'identifier' && isNonceLifetimeFlag(child.text))) return;
    const callsRpc = contains(node, (child) => RPC_METHOD.test(methodOf(child)?.name ?? ''));
    if (callsRpc) this.hit(node, advice.branchesOnNonce, true);
  }

  private checkComparison(node: Node): void {
    const [left, right] = [node.child('left')!, node.child('right')!];
    const operator = this.text.slice(left.end, right.start).trim();
    if (!/^[=!]=/.test(operator) || isLogged(node)) return;
    for (const side of [left, right]) if (this.model.isStoredNonce(side)) this.hit(side, advice.comparesNonce, true);
  }

  // ---- Results -----------------------------------------------------------------------------------

  private settle(): RawFinding[] {
    const seen = new Set<string>();
    return this.hits.flatMap((hit) => {
      const fn = enclosingFunction(hit.node);
      const redundant =
        hit.weak &&
        this.hits.some((other) => !other.weak && other.advice.ruleId !== 'nonce-account-management' && enclosingFunction(other.node) === fn);
      if (redundant) return [];
      const start = this.anchor(hit.node);
      const key = `${this.text.lastIndexOf('\n', start)}:${hit.advice.ruleId}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ file: this.file, start, end: hit.node.end, advice: hit.advice }];
    });
  }

  /** Where to point: at the method name when the receiver of a call starts on an earlier line. */
  private anchor(node: Node): number {
    if (!methodOf(node)) return node.start;
    const callee = node.child('function')!;
    const access = callee.type === 'generic_function' ? callee.child('function')! : callee;
    const name = access.child('field')!;
    return this.text.slice(node.start, name.start).includes('\n') ? name.start : node.start;
  }
}

function contains(root: Node, matches: (node: Node) => boolean): boolean {
  return matches(root) || root.children.some((child) => contains(child, matches));
}

function isPattern(node: Node): boolean {
  for (let current: Node | undefined = node; current; current = current.parent) {
    if (/_pattern$/.test(current.type) || current.field === 'pattern') return true;
    if (/(_expression|_arguments|^arguments|_declaration|^block)$/.test(current.type)) return false;
  }
  return false;
}

/** `x == SystemInstruction::Foo` or `matches!(x, SystemInstruction::Foo)`. */
function isComparison(node: Node): boolean {
  const owner = ancestor(node, (candidate) => /^(binary_expression|macro_invocation|block)$/.test(candidate.type));
  return owner?.type === 'binary_expression' || owner?.child('macro')?.text === 'matches';
}

/** Anchor account lists name the accounts of an instruction; they are not stored or signed offline. */
function isAnchorAccounts(item: Node): boolean {
  const siblings = item.parent?.children ?? [];
  for (let index = siblings.indexOf(item) - 1; siblings[index]?.type === 'attribute_item'; index--) {
    if (/derive\([^)]*\bAccounts\b/.test(siblings[index]!.text)) return true;
  }
  return false;
}
