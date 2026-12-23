import { ts } from 'ts-morph';
import { isSigningPayload, isNonceLifetimeFlag, isNonceLifetimeLabel, mentionsNonce } from '../names.ts';
import { advice, severityOf } from '../rules.ts';
import { atLeast } from '../types.ts';
import type { Advice, Analysis, RawFinding } from '../types.ts';
import {
  ADVANCE_CALLS,
  calleeName,
  enclosingFunction,
  findProperty,
  isAssignment,
  isInspection,
  isNullish,
  isWithin,
  LIFETIME_FIELDS,
  memberKey,
  Model,
  NONCE,
  outermost,
  propertyValue,
  RECENT,
  REPLACEMENT_MODULE,
  SOLANA_MODULE,
  unwrap,
} from './model.ts';
import type { ParameterPath } from './model.ts';
import { createProgram, isDeeplyNested } from './program.ts';
import type { Surroundings } from './program.ts';

/** Names that mean durable nonce transactions wherever they appear, across Kit 2 to 8 and web3.js 2 RCs. */
const SETS_LIFETIME = new Set(['setTransactionMessageLifetimeUsingDurableNonce', 'setTransactionLifetimeUsingDurableNonce']);
const REQUIRES_LIFETIME = new Set([
  'assertIsTransactionMessageWithDurableNonceLifetime',
  'isTransactionMessageWithDurableNonceLifetime',
  'assertIsTransactionWithDurableNonceLifetime',
  'isTransactionWithDurableNonceLifetime',
  'assertIsDurableNonceTransactionMessage',
  'assertIsDurableNonceTransaction',
  'isDurableNonceTransaction',
]);
const CONFIRMS_NONCE = new Set([
  'sendAndConfirmDurableNonceTransactionFactory',
  'waitForDurableNonceTransactionConfirmation',
  'createNonceInvalidationPromiseFactory',
]);
const NONCE_ERRORS = new Set([
  'TransactionExpiredNonceInvalidError',
  'SOLANA_ERROR__INVALID_NONCE',
  'SOLANA_ERROR__NONCE_INVALID',
  'SOLANA_ERROR__NONCE_ACCOUNT_NOT_FOUND',
  'SOLANA_ERROR__TRANSACTION__EXPECTED_NONCE_LIFETIME',
  'SOLANA_ERROR__TRANSACTION__INVALID_NONCE_ACCOUNT_INDEX',
  'SOLANA_ERROR__TRANSACTION__NONCE_ACCOUNT_CANNOT_BE_IN_LOOKUP_TABLE',
  'SOLANA_ERROR__TRANSACTION__INVALID_NONCE_TRANSACTION_INSTRUCTIONS_MISSING',
  'SOLANA_ERROR__TRANSACTION__INVALID_NONCE_TRANSACTION_FIRST_INSTRUCTION_MUST_BE_ADVANCE_NONCE',
]);
const NONCE_LIFETIME_TYPES = new Set([
  'DurableNonceTransactionConfirmationStrategy',
  'NonceInformation',
  'TransactionNonceCtor',
  'TransactionMessageWithDurableNonceLifetime',
  'TransactionWithDurableNonceLifetime',
  'TransactionDurableNonceLifetime',
  'IDurableNonceTransactionMessage',
]);

const CREATE_CALLS = new Set([
  'createNonceAccount',
  'nonceInitialize',
  'getInitializeNonceAccountInstruction',
  'initializeNonceAccount',
]);
const WITHDRAW_CALLS = new Set(['nonceWithdraw', 'getWithdrawNonceAccountInstruction', 'withdrawNonceAccount']);
const MANAGE_CALLS = new Set([
  'nonceAuthorize',
  'getAuthorizeNonceAccountInstruction',
  'authorizeNonceAccount',
  'getUpgradeNonceAccountInstruction',
  'upgradeNonceAccount',
]);
/** Kit's generated instruction builders: the names are unambiguous without looking at the receiver. */
const KIT_BUILDER = /^(get|create)\w+NonceAccountInstruction$/;
const KIT_PARSER = /^parse\w+NonceAccountInstruction$/;
const SYSTEM_DECODER = /^decodeNonce(Initialize|Advance|Withdraw|Authorize)$/;
const KIT_READS = new Set(['decodeNonce', 'getNonceDecoder', 'getNonceCodec']);

const RPC_CALLS = new Set([
  'simulateTransaction',
  'sendTransaction',
  'sendRawTransaction',
  'sendEncodedTransaction',
  'confirmTransaction',
  'sendAndConfirmTransaction',
  'sendAndConfirmRawTransaction',
  'getSignatureStatus',
  'getSignatureStatuses',
]);
const BLOCKHASH_SETTERS = new Set(['setBlockhash', 'setRecentBlockhash', 'setLatestBlockhash']);
/** How deep in an argument a blockhash is looked for. Recursive functions would otherwise lead ever deeper. */
const MAX_PATH = 4;

interface Hit {
  node: ts.Node;
  advice: Advice;
  /** Only worth reporting when nothing more specific, and at least as severe, was found in the same function. */
  weak?: boolean;
  /** Covers the calls nested inside it, such as the `nonceAdvance` within `nonceInfo`. */
  absorbs?: boolean;
}

/** A place that takes a blockhash, and the value it is given. */
interface Slot {
  value: ts.Expression;
  slot: ts.Node;
  /** Where the blockhash is, if the value is an object or a list. */
  path: readonly string[];
  /** See `ParameterPath`. */
  storedOnly?: boolean;
}

/** @param sources contents of the files to audit, keyed by path relative to the report base */
export function auditJs(sources: ReadonlyMap<string, string>, { barrels, packages }: Surroundings): Analysis {
  try {
    return analyse(sources, { barrels, packages });
  } catch (error) {
    const tooDeep = error instanceof RangeError
      ? [...sources, ...barrels].filter(([path, text]) => isDeeplyNested(path, text)).map(([path]) => path)
      : [];
    const rest = (files: ReadonlyMap<string, string>) => new Map([...files].filter(([path]) => !tooDeep.includes(path)));
    // TypeScript's binder is shared between programs and was left in the middle of a file. Binding another resets it.
    createProgram(new Map([['empty.ts', '']]), { barrels, packages }).getTypeChecker();
    if (tooDeep.length) {
      const safe = auditJs(rest(sources), { barrels: rest(barrels), packages });
      return { ...safe, tooDeep: [...tooDeep, ...safe.tooDeep] };
    }
    // A shallow file can exhaust the checker via a graph of aliases. Isolate
    // the failing input and disclose loss of cross-file coverage on fallback.
    const result: Analysis = { findings: [], malformed: [], tooDeep: [], limited: [], failed: [] };
    for (const [file, text] of sources) {
      try {
        const single = analyse(new Map([[file, text]]), { barrels: new Map(), packages });
        result.findings.push(...single.findings);
        result.malformed.push(...single.malformed);
        result.limited.push(file);
      } catch (error) {
        result.failed.push({ file, reason: String(error) });
      }
    }
    if (result.failed.length && result.limited.length) {
      const failed = new Set(result.failed.map(({ file }) => file));
      const safe = new Map([...sources].filter(([file]) => !failed.has(file)));
      const recovered = auditJs(safe, { barrels, packages });
      return { ...recovered, failed: [...result.failed, ...recovered.failed] };
    }
    return result;
  }
}

function analyse(sources: ReadonlyMap<string, string>, surroundings: Surroundings): Analysis {
  const program = createProgram(sources, surroundings);
  const files = [...sources.keys()].map((path) => program.getSourceFile(`/${path}`)!);
  const model = new Model(program, files);
  return {
    findings: new Detector(model).run(files),
    limited: [...model.limited],
    failed: [],
    malformed: files.filter((file) => program.getSyntacticDiagnostics(file).some(isSyntaxError)).map((file) => file.fileName.slice(1)),
    tooDeep: [],
  };
}

/** Types in a `.js` file, as Flow has them, are parsed all the same: codes from 8000 say that they do not belong there. */
const isSyntaxError = ({ code }: ts.Diagnostic): boolean => code < 8000 || code >= 9000;

class Detector {
  private readonly model: Model;
  private readonly hits: Hit[] = [];
  /** Nonce fetches whose value was seen reaching a transaction lifetime. */
  private readonly consumed = new Set<ts.Node>();
  private readonly checkedSlots = new Map<ts.Node, Set<string>>();
  /** Values written to something called a blockhash, for when the transaction itself is out of sight. */
  private readonly namedSlots: { slot: ts.Node; value: ts.Expression }[] = [];
  private readonly advances: ts.CallExpression[] = [];
  private readonly fetches: { call: ts.CallExpression; api: string }[] = [];

  // Per file.
  private solana = false;

  constructor(model: Model) {
    this.model = model;
  }

  run(files: readonly ts.SourceFile[]): RawFinding[] {
    for (const file of files) {
      this.solana = this.model.usesSolana(file);
      this.visit(file);
    }
    // These depend on lifetimes found anywhere in the audited files.
    for (const { slot, value } of this.namedSlots) this.checkNamedSlot(slot, value);
    for (const call of this.advances) this.judgeAdvance(call);
    for (const { call, api } of this.fetches) {
      const used = this.consumed.has(call) || this.model.isNonceValueUsed(call);
      this.hit(call, used ? advice.fetchesNonceForLifetime(api) : advice.readsNonceAccount(api));
    }
    return this.settle();
  }

  private hit(node: ts.Node, found: Advice, options: Pick<Hit, 'weak' | 'absorbs'> = {}): void {
    this.hits.push({ node, advice: found, ...options });
  }

  private visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;

    if (ts.isIdentifier(node)) this.checkName(node);
    else if (ts.isObjectLiteralExpression(node)) this.checkObject(node);
    else if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) this.checkAssignment(node);
    else if (ts.isBinaryExpression(node) && isEquality(node.operatorToken.kind)) this.checkComparison(node);
    else if (ts.isCaseClause(node)) this.checkLabel(node.expression);
    else if (ts.isVariableDeclaration(node)) this.checkDeclaration(node);
    else if (ts.isPropertyAccessExpression(node)) this.checkNonceInfoRead(node);
    else if (ts.isInterfaceDeclaration(node)) this.checkDataType(node.name, node.members);
    else if (ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type)) this.checkDataType(node.name, node.type.members);
    else if (ts.isIfStatement(node)) this.checkBranch(node, node.expression, [node.thenStatement, node.elseStatement]);
    else if (ts.isConditionalExpression(node)) this.checkBranch(node, node.condition, [node.whenTrue, node.whenFalse]);
    else if (ts.isStringLiteral(node)) this.checkErrorName(node);
    if (ts.isCallExpression(node)) this.checkCall(node);
    if (ts.isNewExpression(node) && node.arguments?.[0] && this.isTransactionClass(node)) {
      for (const property of this.model.optionProperties(node.arguments[0], 'nonceInfo')) {
        const info = propertyValue(property);
        if (info && !isNullish(info)) this.checkNonceInfo(property, info);
      }
    }

    ts.forEachChild(node, (child) => this.visit(child));
  }

  // ---- Names that are unambiguous on their own -------------------------------------------------

  private checkName(identifier: ts.Identifier): void {
    const { parent } = identifier;
    if (isDeclaredHere(identifier) || isInTypeQuery(identifier)) return;
    const access = ts.isPropertyAccessExpression(parent) && parent.name === identifier ? parent : identifier;
    if (ts.isCallExpression(access.parent) && access.parent.expression === access) return;
    const inType = ts.isTypeReferenceNode(parent) || ts.isQualifiedName(parent) || ts.isExpressionWithTypeArguments(parent);
    if (!inType && !NONCE_ERRORS.has(identifier.text) && !ts.isBinaryExpression(access.parent) && !ts.isCaseClause(access.parent)) return;
    const name = this.model.originOf(access).path.at(-1) ?? identifier.text;

    if (NONCE_LIFETIME_TYPES.has(name)) {
      if (inType) this.hit(identifier, advice.nonceLifetimeType(name), { weak: true });
      return;
    }
    if (NONCE_ERRORS.has(name)) this.hit(access, advice.nonceErrorHandling(name));
  }

  private checkApi(name: string, use: ts.CallExpression): void {
    if (REQUIRES_LIFETIME.has(name) && name.startsWith('is')) {
      const parent = outermost(use).parent;
      const symbol = ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && this.model.symbolOf(parent.name);
      const reads = symbol ? this.model.referencesTo(symbol) : [];
      if (!rejectsNonce(use) && !(reads.length && reads.every(rejectsNonce))) this.hit(use, advice.detectsNonceLifetime(name));
      return;
    }
    const found = SETS_LIFETIME.has(name)
      ? advice.setsNonceLifetime(name)
      : REQUIRES_LIFETIME.has(name)
        ? advice.requiresNonceLifetime(name)
        : CONFIRMS_NONCE.has(name)
          ? advice.nonceConfirmation(name)
          : NONCE_ERRORS.has(name)
            ? advice.nonceErrorHandling(name)
            : name === 'isAdvanceNonceAccountInstruction'
              ? advice.readsNonceAccount(name)
              : undefined;
    if (!found) return;

    this.hit(use, found);
  }

  private checkErrorName(literal: ts.StringLiteral): void {
    if (!NONCE_ERRORS.has(literal.text)) return;
    const { parent } = literal;
    if ((ts.isBinaryExpression(parent) && isEquality(parent.operatorToken.kind)) || ts.isCaseClause(parent)) this.hit(literal, advice.nonceErrorHandling(literal.text));
  }

  private checkLabel(value: ts.Expression): void {
    const literal = unwrap(value);
    if (this.solana && ts.isStringLiteral(literal) && isNonceLifetimeLabel(literal.text)) {
      this.hit(literal, advice.detectsNonceLifetime(literal.text), { weak: true });
    }
  }

  private checkComparison({ left, right }: ts.BinaryExpression): void {
    if (isInspection(left)) return;
    this.checkLabel(left);
    this.checkLabel(right);
    if (isNullish(left) || isNullish(right)) return;
    for (const side of [left, right]) if (this.model.isStoredNonce(side)) this.hit(side, advice.comparesNonce, { weak: true });
  }

  // ---- Object literals and assignments ---------------------------------------------------------

  private checkNonceInfo(slot: ts.Node, info: ts.Expression, standalone = false): void {
    const lifetime = this.model.nonceInfoLifetime(info);
    const use = standalone ? advice.setsNonceLifetime('nonceInstruction') : advice.nonceInfo;
    const found = lifetime.flags & NONCE ? use : lifetime.flags & RECENT ? advice.advanceWithRecent : advice.advanceUnknownLifetime;
    this.hit(slot, found, { absorbs: true, weak: standalone });
    for (const source of lifetime.sources) this.consumed.add(source);
  }

  private checkObject(object: ts.ObjectLiteralExpression): void {
    const nonceInfo = findProperty(object, 'nonceInfo');
    const info = nonceInfo && propertyValue(nonceInfo);
    if (nonceInfo && info && !isNullish(info) && (this.isNonceInformation(info) || this.isAssignedToTransaction(object))) {
      this.checkNonceInfo(nonceInfo, info);
    }

    // A `NonceInformation` literal kept in a variable; reported only if its use as `nonceInfo` is not.
    if (findProperty(object, 'nonce') && findProperty(object, 'nonceInstruction')) {
      const { parent } = outermost(object);
      const isNonceInfo = (ts.isPropertyAssignment(parent) && parent.name.getText() === 'nonceInfo') || isWriteTo(parent, 'nonceInfo');
      if (!isNonceInfo) this.checkNonceInfo(object, object, true);
    }

    if (findProperty(object, 'nonceAccountPubkey') && findProperty(object, 'nonceValue')) {
      const call = argumentOf(object);
      const name = call && calleeName(call);
      if (call && name && /confirm/i.test(name)) this.hit(call, advice.nonceConfirmation(name));
      else this.hit(object, advice.nonceConfirmation('DurableNonceTransactionConfirmationStrategy'));
    }

    const constraint = findProperty(object, 'lifetimeConstraint');
    const value = constraint && propertyValue(constraint);
    if (constraint && value && this.model.optionProperties(value, 'nonce').length && (this.model.nonceInfoLifetime(value).flags & NONCE)) {
      this.hit(constraint, advice.setsNonceLifetime('lifetimeConstraint'));
    }

    for (const key of LIFETIME_FIELDS) {
      const field = findProperty(object, key);
      const hash = field && propertyValue(field);
      if (field && hash) this.checkBlockhash(hash, field);
    }

    const blockhash = findProperty(object, 'blockhash');
    const hash = blockhash && propertyValue(blockhash);
    if (blockhash && hash) {
      const call = argumentOf(object);
      if (call && calleeName(call) === 'confirmTransaction') {
        if (this.model.asBlockhash(hash).flags & NONCE) this.hit(call, advice.nonceConfirmation('confirmTransaction'));
      } else if (this.takesBlockhash(object)) {
        this.checkBlockhash(hash, blockhash);
      } else if (!isInspection(object)) {
        this.namedSlots.push({ slot: blockhash, value: hash });
      }
    }
  }

  private checkDeclaration({ name, initializer }: ts.VariableDeclaration): void {
    if (initializer && ts.isIdentifier(name) && namesBlockhash(name.text) && !this.model.isOnlyInspected(name)) {
      this.namedSlots.push({ slot: name.parent, value: initializer });
    }
  }

  /** `blockhash = account.nonce`, where the value was read from a nonce account and no transaction was seen to use it. */
  private checkNamedSlot(slot: ts.Node, value: ts.Expression): void {
    const { sources } = this.model.asBlockhash(value);
    if (sources.length > 0 && !sources.some((source) => this.consumed.has(source))) this.checkBlockhash(value, slot);
  }

  private checkAssignment(assignment: ts.BinaryExpression): void {
    const target = unwrap(assignment.left);
    const name = ts.isPropertyAccessExpression(target) ? target.name : target;
    if (ts.isIdentifier(name) && namesBlockhash(name.text)) this.namedSlots.push({ slot: assignment, value: assignment.right });
    if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
    const key = memberKey(target);
    if (key && LIFETIME_FIELDS.includes(key)) this.checkBlockhash(assignment.right, assignment);
    if (key === 'nonceInfo' && !isNullish(assignment.right) && this.model.isTransaction(target.expression)) {
      this.checkNonceInfo(assignment, assignment.right);
    }
  }

  /**
   * Reports `slot` if a durable nonce can reach it, and follows parameters out to the callers that pass one.
   *
   * @param path where the blockhash is, if the value is an object or a list
   */
  private checkBlockhash(value: ts.Expression, slot: ts.Node, path: readonly string[] = []): void {
    const pending: Slot[] = [{ value, slot, path }];
    for (const { value, slot, path, storedOnly = false } of pending) {
      const checked = this.checkedSlots.get(slot) ?? new Set();
      const question = `${path.join('.')} ${storedOnly}`;
      if (checked.has(question)) continue;
      this.checkedSlots.set(slot, checked.add(question));

      const { flags, sources, params } = this.model.asBlockhash(value, path, storedOnly);
      if (flags & NONCE) {
        const entries = path.length === 0 ? this.whereNonceEnters(value, flags) : undefined;
        for (const node of entries ?? [slot]) this.hit(node, advice.nonceAsBlockhash);
        for (const source of sources) this.consumed.add(source);
      }
      pending.push(...params.flatMap((param) => this.argumentsFor(param)));
    }
  }

  /**
   * A variable that holds a nonce on one path and a recent blockhash on another says nothing about any
   * single use of it. Point at the assignments that put the nonce there instead.
   */
  private whereNonceEnters(value: ts.Expression, flags: number): ts.Node[] | undefined {
    if (!(flags & RECENT)) return undefined;
    const entries = this.model.valuesOf(value).filter((written) => this.model.asBlockhash(written).flags & NONCE);
    if (entries.length === 0) return undefined;
    return entries.map((written) => {
      const { parent } = outermost(written);
      return ts.isBinaryExpression(parent) ? parent : written;
    });
  }

  private argumentsFor({ declaration, path, storedOnly }: ParameterPath): Slot[] {
    const fn = declaration.parent;
    if (!ts.isFunctionLike(fn) || !('body' in fn)) return [];
    if (path.length > MAX_PATH) {
      this.model.limit(declaration);
      return [];
    }
    const index = fn.parameters.indexOf(declaration);
    return this.model.callsTo(fn as Parameters<Model['callsTo']>[0]).flatMap((call) => {
      const argument = call.arguments?.[index];
      if (!argument || ts.isSpreadElement(argument)) return [];
      // In an object written out in the call, point at the property.
      let found: Slot = { value: argument, slot: argument, path };
      for (let object = unwrap(argument); found.path.length > 0 && ts.isObjectLiteralExpression(object); object = unwrap(found.value)) {
        const property = findProperty(object, found.path[0]!);
        const value = property && propertyValue(property);
        if (!value) break;
        found = { value, slot: property, path: found.path.slice(1) };
      }
      return { ...found, storedOnly };
    });
  }

  private isTransactionClass(node: ts.NewExpression): boolean {
    const visited = new Set<ts.Expression>();
    for (let type: ts.Expression | undefined = node.expression; type && !visited.has(type); type = this.model.baseClassOf(type)) {
      visited.add(type);
      const { module, path } = this.model.originOf(type);
      const foreign = module !== undefined && !module.startsWith('.') && !SOLANA_MODULE.test(module);
      if (path.at(-1) === 'Transaction') return !foreign;
    }
    return false;
  }

  /** `Object.assign(tx, { nonceInfo })`. */
  private isAssignedToTransaction(object: ts.ObjectLiteralExpression): boolean {
    const call = argumentOf(object);
    const target = call?.arguments[0];
    return target !== undefined && target !== object && call?.expression.getText() === 'Object.assign' && this.model.isTransaction(target);
  }

  private isNonceInformation(value: ts.Expression): boolean {
    return this.model.evaluate(value).some((shape) => shape.kind === 'object' && findProperty(shape.node, 'nonceInstruction') !== undefined);
  }

  /** Whether an object with a `blockhash` configures or describes a transaction lifetime, whatever the value is called. */
  private takesBlockhash(object: ts.ObjectLiteralExpression): boolean {
    const { parent } = outermost(object);
    if (ts.isNewExpression(parent)) return this.isTransactionClass(parent);
    if (ts.isCallExpression(parent) && /^(confirmTransaction|setTransactionMessageLifetimeUsingBlockhash)$/.test(this.model.apiOf(parent) ?? '')) return true;
    return this.solana && findProperty(object, 'lastValidBlockHeight') !== undefined;
  }

  // ---- Calls -----------------------------------------------------------------------------------

  private checkCall(call: ts.CallExpression): void {
    const name = this.model.apiOf(call);
    if (name === undefined) return;
    this.checkApi(name, call);

    if (this.isSystemInstruction(call, name)) {
      const api = this.apiName(call);
      if (ADVANCE_CALLS.has(name)) this.advances.push(call);
      else if (CREATE_CALLS.has(name)) this.hit(call, advice.createsNonceAccount(api));
      else if (WITHDRAW_CALLS.has(name)) this.hit(call, advice.withdrawsNonceAccount(api));
      else if (MANAGE_CALLS.has(name)) this.hit(call, advice.managesNonceAccount(api));
      return;
    }

    const fetch = this.model.nonceFetch(call);
    if (fetch) {
      this.fetches.push({ call, api: fetch });
      return;
    }

    const callee = unwrap(call.expression);
    const reader = this.readerName(callee, name);
    if (reader) this.hit(call, advice.readsNonceAccount(reader));

    const first = call.arguments[0];
    if (BLOCKHASH_SETTERS.has(name) && first && this.solana) this.checkBlockhash(first, call);
    if (!ts.isPropertyAccessExpression(callee)) return;
    if (name === 'simulateTransaction' && first && this.model.lifetimeOf(first).flags & NONCE) {
      this.hit(call, advice.simulatesNonceTransaction);
    }
    if (this.isOfflineSerialization(call, callee, name) && this.model.lifetimeOf(callee.expression).flags & NONCE) {
      this.hit(call, advice.serializesNonceTransaction);
    }
    if (RPC_CALLS.has(name) && this.solana && call.arguments.some((argument) => containsLifetimeFlag(argument))) {
      this.hit(call, advice.branchesOnNonce, { weak: true });
    }
  }

  private isSystemInstruction(call: ts.CallExpression, name: string): boolean {
    if (!mentionsNonce(name)) return false;
    const { path, local, module } = this.model.originOf(call.expression);
    if (local) return isMemberOf('SystemProgram', call.expression);
    if (REPLACEMENT_MODULE.test(module ?? '')) return false;
    // A relative import that did not resolve is generated code, usually the client of the repository's own program.
    if (KIT_BUILDER.test(name)) return !module?.startsWith('.') || /system/i.test(module);
    const owner = path.at(-2);
    if (owner === 'SystemProgram') return true;
    // Kit's `client.system.instructions.advanceNonceAccount(...)`, Anchor's `system.methods...`.
    return (owner === 'instructions' || owner === 'methods') && path.at(-3) === 'system';
  }

  private apiName(call: ts.CallExpression): string {
    const { path } = this.model.originOf(call.expression);
    const isMember = path.at(-2) === 'SystemProgram' || isMemberOf('SystemProgram', call.expression);
    return isMember ? `SystemProgram.${path.at(-1)}` : path.at(-1)!;
  }

  /** What to call a function that decodes nonce accounts or nonce instructions, if this is one. */
  private readerName(callee: ts.Expression, name: string): string | undefined {
    if (KIT_READS.has(name)) return this.model.isSystemClient(callee) ? name : undefined;
    const owner = name === 'fromAccountData' ? 'NonceAccount' : SYSTEM_DECODER.test(name) ? 'SystemInstruction' : undefined;
    if (!owner && !KIT_PARSER.test(name)) return undefined;
    const { path, local } = this.model.originOf(callee);
    if (local) return owner === 'SystemInstruction' && isMemberOf(owner, callee) ? `${owner}.${name}` : undefined;
    if (!owner) return name;
    return path.at(-2) === owner ? `${owner}.${name}` : undefined;
  }

  /** Serialization that only makes sense for signing or sending later, not on the way into `sendRawTransaction`. */
  private isOfflineSerialization(call: ts.CallExpression, callee: ts.PropertyAccessExpression, name: string): boolean {
    if (name === 'serializeMessage') return true;
    if (name !== 'serialize') return false;
    const options = call.arguments[0] && unwrap(call.arguments[0]);
    if (options && ts.isObjectLiteralExpression(options)) {
      const requireAll = findProperty(options, 'requireAllSignatures');
      const value = requireAll && propertyValue(requireAll);
      if (value?.kind === ts.SyntaxKind.FalseKeyword) return true;
    }
    const receiver = unwrap(callee.expression);
    return ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'message';
  }

  private judgeAdvance(call: ts.CallExpression): void {
    const { lifetime, leads } = this.model.carrierOf(call);
    if (!leads) this.hit(call, advice.advanceNotFirst);
    else if (lifetime.flags & NONCE) this.hit(call, advice.advanceFirst);
    else if (lifetime.flags & RECENT) this.hit(call, advice.advanceWithRecent);
    else this.hit(call, advice.advanceUnknownLifetime);
  }

  // ---- Code that expects durable nonces ----------------------------------------------------------

  private checkNonceInfoRead(access: ts.PropertyAccessExpression): void {
    if (access.name.text !== 'nonceInfo' || !this.model.isTransaction(access.expression)) return;
    const { parent } = outermost(access);
    if (ts.isBinaryExpression(parent) && isAssignment(parent.operatorToken.kind) && unwrap(parent.left) === access) return;
    if (!isInspection(access)) this.hit(access, advice.detectsNonceLifetime('nonceInfo'), { weak: true });
  }

  private checkDataType(name: ts.Identifier, members: ts.NodeArray<ts.TypeElement>): void {
    const fields = members.flatMap((member) => (member.name && ts.isIdentifier(member.name) ? [member.name.text] : []));
    if (!this.model.isExecutionInput(name) && isSigningPayload(name.text, fields, this.solana)) this.hit(name, advice.noncePayload(name.text));
  }

  private checkBranch(node: ts.Node, condition: ts.Expression, branches: (ts.Node | undefined)[]): void {
    if (!this.solana || !containsLifetimeFlag(condition)) return;
    if (branches.some((branch) => branch && contains(branch, (child) => ts.isCallExpression(child) && RPC_CALLS.has(calleeName(child) ?? '')))) {
      this.hit(node, advice.branchesOnNonce, { weak: true });
    }
  }

  // ---- Results ---------------------------------------------------------------------------------

  private settle(): RawFinding[] {
    const absorbers = this.hits.filter((hit) => hit.absorbs);
    const separate = this.hits.filter((hit) => !absorbers.some((other) => other.node !== hit.node && isWithin(hit.node, other.node)));
    const kept = separate.filter((hit) => {
      if (!hit.weak) return true;
      const fn = enclosingFunction(hit.node);
      return !separate.some((other) => {
        if (other === hit || enclosingFunction(other.node) !== fn || !atLeast(severityOf(other.advice.ruleId), severityOf(hit.advice.ruleId))) return false;
        return !other.weak || (other.advice.why === hit.advice.why && other.node.pos < hit.node.pos);
      });
    });

    const seen = new Set<string>();
    return kept.flatMap(({ node, advice: found }) => {
      const file = node.getSourceFile();
      const start = anchor(node);
      const key = `${file.fileName}:${file.getLineAndCharacterOfPosition(start).line}:${found.ruleId}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ file: file.fileName.slice(1), start, end: node.getEnd(), advice: found }];
    });
  }
}

/** Where to point: at the method name when the receiver of a call starts on an earlier line. */
function anchor(node: ts.Node): number {
  const callee = ts.isCallExpression(node) ? unwrap(node.expression) : node;
  if (ts.isPropertyAccessExpression(callee)) {
    const file = node.getSourceFile();
    const nameStart = callee.name.getStart();
    const receiverStart = callee.expression.getStart();
    if (file.getLineAndCharacterOfPosition(nameStart).line !== file.getLineAndCharacterOfPosition(receiverStart).line) return nameStart;
  }
  return node.getStart();
}

/** Whether this identifier introduces the name (a declaration or an object key) instead of using it. */
function isDeclaredHere(identifier: ts.Identifier): boolean {
  const { parent } = identifier;
  if (ts.isPropertyAccessExpression(parent) || ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isBindingElement(parent)) return parent.name === identifier || parent.propertyName === identifier;
  return (parent as { name?: ts.Node }).name === identifier;
}

/** `typeof sendAndConfirm...` in a type annotation. */
function isInTypeQuery(node: ts.Node): boolean {
  let { parent } = node;
  while (ts.isQualifiedName(parent)) parent = parent.parent;
  return ts.isTypeQueryNode(parent);
}

/** `SystemProgram.x` by that very name: how to recognise web3.js where its source is among the audited files. */
function isMemberOf(owner: string, callee: ts.Expression): boolean {
  const access = unwrap(callee);
  return ts.isPropertyAccessExpression(access) && ts.isIdentifier(access.expression) && access.expression.text === owner;
}

function argumentOf(object: ts.Node): ts.CallExpression | undefined {
  const node = outermost(object);
  return ts.isCallExpression(node.parent) && node.parent.expression !== node ? node.parent : undefined;
}

function isWriteTo(node: ts.Node, name: string): boolean {
  if (!ts.isBinaryExpression(node) || !isAssignment(node.operatorToken.kind)) return false;
  const target = unwrap(node.left);
  return memberKey(target) === name;
}

function contains(root: ts.Node, matches: (node: ts.Node) => boolean): boolean {
  return matches(root) || ts.forEachChild(root, (child) => contains(child, matches) || undefined) === true;
}

/** A positive guard that stops a durable transaction from being sent is already safe. */
function rejectsNonce(predicate: ts.Expression): boolean {
  const value = outermost(predicate);
  const parent = value.parent;
  const branch = ts.isIfStatement(parent) && parent.expression === value ? parent.thenStatement
    : ts.isConditionalExpression(parent) && parent.condition === value ? parent.whenTrue
    : ts.isBinaryExpression(parent) && parent.left === value && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? parent.right
    : undefined;
  if (!branch) return false;
  const last = ts.isBlock(branch) ? branch.statements.at(-1) : branch;
  if (!last) return false;
  if (ts.isThrowStatement(last)) return true;
  const result = ts.isReturnStatement(last) || ts.isExpressionStatement(last) ? last.expression : last;
  return !result || result.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isCallExpression(result) && /^(reject|fail|throwError)$/.test(calleeName(result) ?? ''));
}

function isEquality(operator: ts.SyntaxKind): boolean {
  return (
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    operator === ts.SyntaxKind.EqualsEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsToken
  );
}

/** `blockhash`, `effectiveBlockhash`; not `nonceBlockhash`, which may just be where a nonce is kept. */
const namesBlockhash = (name: string): boolean => /block_?hash$/i.test(name) && !mentionsNonce(name);

const containsLifetimeFlag = (node: ts.Node): boolean =>
  contains(node, (child) => ts.isIdentifier(child) && isNonceLifetimeFlag(child.text));

