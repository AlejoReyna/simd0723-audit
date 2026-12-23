/** Splits an identifier into lower-case words: `nonceAccountInfo`, `NONCE_ACCOUNT_INFO` -> nonce, account, info. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** Matches whole words, so `noncentral` is not a nonce; run-together names like `nonceinfo` are. */
const NONCE_WORD = /^nonce(s|d)?$|^nonce(acc(oun)?t|hash|value|info|data|auth(ority)?|pubkey|key)s?$/;

/** Words that go with a nonce's value, as opposed to its account, authority or instruction. */
const NONCE_VALUE_WORD = /^(nonces?|nonce(hash|value)|durable|value|hash|blockhash|current|stored|latest|fresh|new|str|string|base58|b58|bs58)$/;

/** Whether the names met on the way to a value, outermost first, say that it is the value of a nonce. */
export function namesNonceValue(path: readonly string[]): boolean {
  const last = path.findLast((name) => !/^\d+$/.test(name));
  return path.some(mentionsNonce) && last !== undefined && words(last).every((word) => NONCE_VALUE_WORD.test(word));
}

export const mentionsNonce = (name: string): boolean => words(name).some((word) => NONCE_WORD.test(word));

export const hasWord = (name: string, pattern: RegExp): boolean => words(name).some((word) => pattern.test(word));

/** `recentBlockhash`, `blockhash`, `recent_blockhash`, `latestBlockHash`: a slot that takes a transaction lifetime. */
export const isBlockhashName = (name: string): boolean => /^(recent|latest)?_?block_?hash$/i.test(name);

/** `'durable_nonce'`, `'durable-nonce'`, `'durableNonce'`: how code names the kind of lifetime a transaction has. */
export const isNonceLifetimeLabel = (text: string): boolean => /^durable[-_ ]?nonce$/i.test(text);

type NonceField = 'account' | 'authority' | 'value' | 'durable' | 'payload';

/** What a field of a data type says about durable nonces. */
function classifyField(name: string): NonceField | undefined {
  const parts = words(name);
  if (parts.some((word) => NONCE_WORD.test(word))) {
    if (parts.includes('durable')) return 'durable';
    if (parts.some((word) => /^(auth|authority|authorized|authorised|signer)$/.test(word))) return 'authority';
    if (parts.some((word) => /^(account|acct|acc|pubkey|address|addr|pk)$/.test(word))) return 'account';
    if (/^(current|stored)?_?nonce_?(value|hash|blockhash|str|string)?$/i.test(name)) return 'value';
    return undefined;
  }
  if (isBlockhashName(name)) return 'payload';
  if (parts.some((word) => /^(tx|txn|transaction|message|msg|signature|signatures|instructions)$/.test(word))) return 'payload';
  return undefined;
}

/**
 * Whether a data type is shaped around a durable nonce transaction: it names a nonce account next to
 * the nonce value or a transaction, or says "durable nonce" outright.
 */
export function describesDurableNonceTransaction(fieldNames: Iterable<string>): boolean {
  const kinds = new Set<NonceField | undefined>();
  for (const name of fieldNames) kinds.add(classifyField(name));
  if (kinds.has('durable')) return true;
  if (kinds.has('account')) return kinds.has('value') || kinds.has('payload');
  return kinds.has('authority') && kinds.has('value');
}

/** A signature and a nonce alone also describe login challenges and program authorizations. */
export function isSigningPayload(name: string, fields: string[], solana: boolean, hashType = false): boolean {
  if (!describesDurableNonceTransaction(fields)) return false;
  const transaction = fields.some((field) => isBlockhashName(field) || hasWord(field, /^(transaction|tx|txn|instructions)$/));
  if (fields.some((field) => classifyField(field) === 'durable' || /^(signed|serialized)_?transaction$/i.test(field))) return true;
  if (!solana) return false;
  if (hashType || transaction) return true;
  return !hasWord(name, /^(auth|login|challenge|authentication)$/) && fields.some((field) => hasWord(field, /^(message|msg)$/));
}

const FLAG_WORD = /^(is|has|use|uses|using|with|should|enabled?|tx|txn|transaction|lifetime|mode)$/;

/**
 * `useDurableNonce`, `is_nonce_tx`: whether a transaction uses a durable nonce. Not `nonceAccount`, which
 * may just be an account, nor `isValidNonce`, which is about a login or an order.
 */
export function isNonceLifetimeFlag(name: string): boolean {
  const others = words(name).filter((word) => !NONCE_WORD.test(word));
  if (!mentionsNonce(name)) return false;
  return others.includes('durable') || (others.some((word) => FLAG_WORD.test(word)) && others.every((word) => FLAG_WORD.test(word) || word === 'account'));
}
