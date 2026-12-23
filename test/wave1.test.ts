import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { TestContext } from 'node:test';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import type { Finding, Notice, Severity } from '../src/types.ts';
import { tree } from './helpers.ts';

/** The build, unless `SIMD0723_CLI` names another one, such as the one installed from the packed tarball. */
const cli = resolve(process.env['SIMD0723_CLI'] ?? 'dist/cli.js');
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats.default(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(new URL('./schema/sarif-2.1.0.json', import.meta.url), 'utf8')));

type Expectations = Record<string, Partial<Record<Severity, number[]>>>;

/** Run the built CLI twice on the same sources. No annotations in scanned text can influence discovery. */
function check(t: TestContext, files: Record<string, string>, expected: Expectations, gate: 'high' | 'critical' = 'critical', limited: string[] = []) {
  const cwd = tree(t, files);
  const lines = Object.entries(expected).flatMap(([file, groups]) =>
    Object.entries(groups).flatMap(([severity, numbers]) => numbers.map((line) => `${file}:${line} ${severity}`)));
  const failed = lines.some((line) => line.endsWith('CRITICAL') || (gate === 'high' && line.endsWith('HIGH')));
  function run(format: string) {
    const args = [cli, '.', '--format', format, '--fail-on', gate];
    const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 30_000 });
    assert.ifError(result.error);
    assert.equal(result.status, Number(failed), result.stderr || result.stdout.slice(0, 1500));
    return JSON.parse(result.stdout);
  }
  const { findings, notices, summary } = run('json') as {
    findings: Finding[]; notices: Notice[]; summary: { failed: boolean; failOn: string; filesAnalyzed: number };
  };
  assert.equal(summary.failed, failed);
  assert.equal(summary.failOn, gate.toUpperCase());
  assert.equal(summary.filesAnalyzed, Object.keys(files).length);
  assert.deepEqual(notices.map(({ file }) => file).sort(), limited.sort());
  for (const notice of notices) assert.match(notice.message, /budget exhausted/);
  assert.deepEqual(findings.map(({ file, line, severity }) => `${file}:${line} ${severity}`).sort(), lines.sort());
  const log = run('sarif');
  const valid: boolean = validate(log);
  assert.ok(valid, ajv.errorsText(validate.errors));
  assert.equal(log.version, '2.1.0');
  const { results, invocations } = log.runs[0];
  assert.equal(invocations[0].toolExecutionNotifications.length, notices.length);
  assert.equal(results.length, findings.length);
  findings.forEach(({ ruleId, severity, file, line, column }, i) => {
    const result = results[i];
    const location = result.locations[0].physicalLocation;
    assert.equal(result.ruleId, ruleId);
    assert.equal(result.level, { CRITICAL: 'error', HIGH: 'warning', INFO: 'note' }[severity]);
    assert.deepEqual([location.artifactLocation.uri, location.region.startLine, location.region.startColumn], [file, line, column]);
  });
}

describe('compiled CLI — migration', () => {
  // Reduced from solana-foundation/upgrades-examples@2eaf8e4d21623ac4551299bd0be6c1747e005526,
  // nonce-migration/anza/rust/src/bin/migrate.rs, lines 254–289.
  it('keeps the authorization separate from the last System durable transaction', (t) => {
    check(t, {
      'migrate.rs': `use psigner::durable_nonce::fetch_durable_nonce;
use psigner::spl_nonce::fetch_nonce;
use spl_programmatic_signer_core::{instruction::execute, message::execution_message};
use solana_message::v1;
use solana_system_interface::instruction as system_instruction;
fn migrate() -> Result<()> {
    let nonce = fetch_nonce(&client, &pda_account)?.nonce;
    let auth = execution_message(&id, &pda_account, &pda, nonce, &actions, &keys)?;
    let relay = execute(&id, sign_execution_message(&auth, &keys)?, indices, &auth);
    let durable_nonce = fetch_durable_nonce(&client, &system_account)?;
    let msg = v1::Message::try_compile_with_config(&payer, &[
        system_instruction::advance_nonce_account(&system_account, &payer),
        relay,
    ], durable_nonce, config)?;
    Ok(())
}`,
      'signer.ts': `import { getConsumeNonceInstruction as consume } from '@solana-program/ed25519-programmatic-signer';
import { getCompiledTransactionMessageEncoder } from '@solana/kit';
type ExecutionMessageInput = { nonceAccount: Address; expectedNonce: Address; instructions: Instruction[] };
function compileExecutionMessage({ expectedNonce, nonceAccount, instructions }: ExecutionMessageInput) {
  const marker = consume({ nonceAccount, authority });
  return { version: 1, instructions: [marker, ...instructions], lifetimeToken: expectedNonce };
}
export const authorize = (input: ExecutionMessageInput) =>
  getCompiledTransactionMessageEncoder().encode(compileExecutionMessage(input));`,
      'both.ts': `import { fetchNonce as readAuth } from '@blueshift-gg/vector';
import { TransactionMessage } from '@solana/web3.js';
const auth = await readAuth(client, key);
signAuthorization({ recentBlockhash: auth.nonce });
export function legacy(nonceHash: string) {
  return new TransactionMessage({ payerKey, instructions, recentBlockhash: nonceHash });
}`,
    }, { 'migrate.rs': { CRITICAL: [11, 12] }, 'both.ts': { CRITICAL: [6] } });
  });
});

describe('compiled CLI — lifetime and instruction order', () => {
  it('keeps all four System instructions and fresh nonceInfo at INFO', (t) => {
    check(t, {
      'fresh.ts': `import { Transaction, TransactionMessage, SystemProgram } from '@solana/web3.js';
const { blockhash: freshBlockhash } = await connection.getLatestBlockhash();
new Transaction({ nonceInfo: { nonce: freshBlockhash, nonceInstruction: SystemProgram.nonceAdvance(keys) } });
new TransactionMessage({ recentBlockhash: freshBlockhash, payerKey, instructions: [
  SystemProgram.nonceAdvance(keys),
  SystemProgram.nonceInitialize(init),
  SystemProgram.nonceAuthorize(change),
  SystemProgram.nonceWithdraw(withdraw)
] });`,
      'fresh.rs': `use solana_sdk::{message::Message, transaction::Transaction, system_instruction as sys};
fn online(client: &RpcClient) {
    let fresh_hash = client.get_latest_blockhash().unwrap();
    let mut m = Message::new_with_nonce(vec![], None, key, authority);
    m.recent_blockhash = client.get_latest_blockhash().unwrap();
    let _ = m.serialize();
    let other = Message::new_with_nonce(vec![], None, key, authority);
    Transaction::new(signers, other, fresh_hash);
    let mut tx = Transaction::new_unsigned(Message::new_with_nonce(vec![], None, key, authority));
    tx.sign(signers, fresh_hash);
    Message::new_with_blockhash(&[
        sys::advance_nonce_account(key, authority),
        sys::authorize_nonce_account(key, authority, new_key),
        sys::withdraw_nonce_account(key, authority, to, amount),
    ], None, &fresh_hash);
}`,
    }, { 'fresh.ts': { INFO: [3, 5, 6, 7, 8] }, 'fresh.rs': { INFO: [4, 7, 9, 12, 13, 14] } }, 'high');
  });

  it('honors straight-line hash overrides before signing', (t) => {
    check(t, {
      'override.ts': `import { Transaction, SystemProgram, NonceAccount } from '@solana/web3.js';
const stored = NonceAccount.fromAccountData(bytes);
const tx = new Transaction({ recentBlockhash: stored.nonce });
tx.add(SystemProgram.nonceAdvance(keys));
tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
tx.sign(payer);
let hash = stored.nonce;
hash = (await connection.getLatestBlockhash()).blockhash;
new Transaction({ recentBlockhash: hash }).add(SystemProgram.nonceAdvance(keys));`,
      'override.rs': `use solana_sdk::{message::Message, transaction::Transaction};
fn sign(nonce_hash: Hash, client: &RpcClient) {
    let mut m = Message::new_with_nonce(vec![], Some(payer), k, a);
    m.recent_blockhash = nonce_hash;
    Transaction::new(signers, m, client.get_latest_blockhash().unwrap());
}`,
    }, { 'override.ts': { INFO: [2, 4, 9] }, 'override.rs': { INFO: [3] } }, 'high');
  });

  it('reports the hash slot separately from each leading and non-leading instruction', (t) => {
    check(t, {
      'durable.ts': `import { Transaction, TransactionMessage, SystemProgram, NonceAccount } from '@solana/web3.js';
const stored = NonceAccount.fromAccountData(bytes);
new Transaction({ nonceInfo: { nonce: stored.nonce, nonceInstruction: SystemProgram.nonceAdvance(keys) } });
new TransactionMessage({ recentBlockhash: stored.nonce, payerKey, instructions: [
  SystemProgram.nonceAdvance(keys), transfer] });
new TransactionMessage({ recentBlockhash: stored.nonce, payerKey, instructions: [transfer,
  SystemProgram.nonceAdvance(keys)] });
const tx = new Transaction({ recentBlockhash: stored.nonce });
tx.add(transfer);
tx.add(SystemProgram.nonceAdvance(keys));
new Transaction({ recentBlockhash: opaque }).add(SystemProgram.nonceAdvance(keys));
const unrelated = await connection.getLatestBlockhash();`,
      'durable.rs': `use solana_sdk::{message::Message, transaction::Transaction, system_instruction as sys};
fn build(nonce_hash: Hash, opaque: Hash) {
    let m = Message::new_with_nonce(vec![], None, key, authority);
    Transaction::new(signers, m, nonce_hash);
    let mut tx = Transaction::new_unsigned(Message::new_with_nonce(vec![], None, key, authority));
    tx.sign(signers, nonce_hash);
    Message::new_with_blockhash(&[transfer,
        sys::advance_nonce_account(key, authority)
    ], None, &nonce_hash);
    Message::new_with_blockhash(&[
        sys::advance_nonce_account(key, authority)
    ], None, &opaque);
    let unrelated = client.get_latest_blockhash();
}`,
    }, {
      'durable.ts': { CRITICAL: [3, 4, 5, 6, 8], INFO: [2, 7, 10], HIGH: [11] },
      'durable.rs': { CRITICAL: [3, 4, 5, 6, 7], INFO: [8], HIGH: [11] },
    });
  });

  it('tracks earlier additions through aliases and later prepends to an instruction list', (t) => {
    check(t, {
      'position.ts': `import { SystemProgram, Transaction } from '@solana/web3.js';
const tx = new Transaction({ recentBlockhash: account.nonce });
const alias = tx;
tx.add(transfer);
alias.add(SystemProgram.nonceAdvance(keys));
const list = [SystemProgram.nonceAdvance(keys)];
list.unshift(transfer);
new Transaction({ recentBlockhash: account.nonce }).add(...list);`,
      'position.rs': `use solana_sdk::{message::Message, system_instruction as sys};
fn build(nonce_hash: Hash) {
    let mut ixs = vec![sys::advance_nonce_account(k, a)];
    ixs.insert(0, transfer);
    Message::new_with_blockhash(&ixs, None, &nonce_hash);
}`,
    }, { 'position.ts': { CRITICAL: [2, 8], INFO: [5, 6] }, 'position.rs': { CRITICAL: [5], INFO: [3] } });
  });

  it('does not infer provenance from a base58 literal, an unrelated fetch or an unsigned constructor', (t) => {
    check(t, {
      'unknown.ts': `import { Transaction, SystemProgram } from '@solana/web3.js';
const recent = await connection.getLatestBlockhash();
new Transaction({ recentBlockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k' })
  .add(SystemProgram.nonceAdvance(keys));
new Transaction({ recentBlockhash: unknownHash }).add(SystemProgram.nonceAdvance(keys));`,
      'unknown.rs': `use solana_message::Message;
fn build() { let msg = Message::new_with_nonce(vec![], None, key, authority); }
fn opaque() {
    let nonce_hash = hash!("EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k");
    Message::new_with_blockhash(&[
        solana_sdk::system_instruction::advance_nonce_account(key, authority)
    ], None, &nonce_hash);
}`,
    }, { 'unknown.ts': { HIGH: [4, 5] }, 'unknown.rs': { HIGH: [2, 6] } });
  });

  it('preserves object identity across aliases, nested writes, constructors and overwrites', (t) => {
    check(t, {
      'identity.ts': `import { TransactionMessage, NonceAccount } from '@solana/web3.js';
const stored = NonceAccount.fromAccountData(buf);
const fresh = (await connection.getLatestBlockhash()).blockhash;
class Slot { constructor(readonly hash: string) {} }
const bad = new Slot(stored.nonce), good = new Slot(fresh);
const alias = good;
new TransactionMessage({ recentBlockhash: alias.hash, payerKey, instructions });
new TransactionMessage({ recentBlockhash: bad.hash, payerKey, instructions });
interface Bag { data: { hash: string } }
const a: Bag = {data: {hash: ''}}, b: Bag = {data: {hash: ''}};
a.data.hash = stored.nonce;
const other = b;
other.data.hash = stored.nonce;
b.data.hash = fresh;
new TransactionMessage({ recentBlockhash: other.data.hash, payerKey, instructions });
new TransactionMessage({ recentBlockhash: a.data.hash, payerKey, instructions });`,
      'identity.rs': `use solana_nonce::state::Data;
use solana_message::Message;
struct Slot { hash: Hash }
struct Bag { data: Slot }
fn build(stored: &Data, client: &RpcClient) {
    let mut bad = Bag { data: Slot { hash: Hash::default() } };
    let mut good = Bag { data: Slot { hash: Hash::default() } };
    bad.data.hash = stored.blockhash();
    good.data.hash = stored.blockhash();
    good.data.hash = client.get_latest_blockhash().unwrap();
    let alias = &good;
    Message::new_with_blockhash(ixs, None, &alias.data.hash);
    Message::new_with_blockhash(ixs, None, &bad.data.hash);
}`,
    }, { 'identity.ts': { CRITICAL: [8, 16], INFO: [2] }, 'identity.rs': { CRITICAL: [13], INFO: [5] } });
  });

  it('separates rejection and instruction inspection from reliance, and ignores foreign APIs', (t) => {
    check(t, {
      'control.ts': `import { isTransactionMessageWithDurableNonceLifetime as offline } from '@solana/kit';
import { Connection } from 'auth-service';
interface AuthChallenge { nonceAccount: string; nonce: string; message: string }
function login(conn: Connection, session, challenge) {
  session.nonceInfo = challenge;
  return [conn.getNonce(), session.nonceInfo, 'help: ' + 'TransactionExpiredNonceInvalidError'];
}
function send(msg) {
  if (offline(msg)) throw new Error('unsupported');
  const invalid = offline(msg);
  if (invalid) return Promise.reject(new Error('unsupported'));
  return submit(msg);
}`,
      'control.rs': `use solana_sdk::system_instruction::SystemInstruction;
struct LoginChallenge { nonce_account: String, nonce: String, message: String }
fn check(ix: SystemInstruction) -> bool {
    cipher.with_nonce(nonce_bytes, nonce_size);
    matches!(ix, SystemInstruction::AdvanceNonceAccount)
}`,
    }, { 'control.rs': { INFO: [5] } }, 'high');
  });
});

describe('compiled CLI — API resolution and discovery', () => {
  it('tracks renamed APIs, including a consumer with no nonce-related text', (t) => {
    check(t, {
      'entry.ts': `export { setTransactionMessageLifetimeUsingDurableNonce as offline } from '@solana/kit';`,
      'consumer.ts': `import { offline as signLater } from './entry';
export const message = signLater(config, draft);
client.simulateTransaction(message);`,
      'alias.ts': `import { setTransactionMessageLifetimeUsingDurableNonce as apply } from '@solana/kit';
import { fetchNonce as read, getAdvanceNonceAccountInstruction as bump } from '@solana-program/system';
const account = await read(rpc, address);
const compiled = { ...base, lifetimeToken: account.data.blockhash };
apply(config, msg);
export const ix = bump(accounts);`,
      'append.ts': `import { appendTransactionMessageInstruction as append, setTransactionMessageLifetimeUsingDurableNonce as apply } from '@solana/kit';
import { getAdvanceNonceAccountInstruction as advance } from '@solana-program/system';
const message = apply(config, draft);
const next = append(transfer, message);
append(advance(keys), next);`,
      'common.cjs': `const { setTransactionMessageLifetimeUsingDurableNonce: use } = require('@solana/kit');
module.exports = use(opts, msg);`,
    }, {
      'consumer.ts': { CRITICAL: [2], HIGH: [3] },
      'alias.ts': { CRITICAL: [4, 5], HIGH: [3, 6] },
      'common.cjs': { CRITICAL: [2] },
      'append.ts': { CRITICAL: [3], INFO: [5] },
    });
  });

  it('finds bracket writes, frozen constraints, spreads and a blockhash-only wrapper', (t) => {
    check(t, {
      'builder.ts': `import { Transaction } from '@solana/web3.js';
export function build(blockhash: string, lastValidBlockHeight: number) {
  return new Transaction({ blockhash, lastValidBlockHeight });
}`,
      'compiled.ts': `export function encode(lifetimeToken) { return { ...compiled, lifetimeToken }; }`,
      'app.ts': `import { Transaction, VersionedTransaction, NonceAccount } from '@solana/web3.js';
import { compileTransaction } from '@solana/kit';
import { build } from './builder';
import { encode } from './compiled';
const nonce = NonceAccount.fromAccountData(bytes).nonce;
const tx = VersionedTransaction.deserialize(raw);
tx.message['recentBlockhash'] = nonce;
function create(nonceInfo) {
  const opts = { nonceInfo };
  const legacy = new Transaction({ ...opts, feePayer });
  legacy['nonceInfo'] = nonceInfo;
  return legacy;
}
compileTransaction({ ...message, lifetimeConstraint: Object.freeze({ nonce }) });
build(nonce, limit);
encode(nonce);`,
    }, { 'app.ts': { CRITICAL: [7, 9, 11, 14, 15, 16], INFO: [5] } });
  });

  it('finds v1 compilation, both signing forms, and a query without a nonce keyword', (t) => {
    check(t, {
      'sign.rs': `use solana_message::v1;
use solana_nonce::state::Data;
use solana_transaction::Transaction;
fn build(stored: &Data, tx: &mut Transaction) {
    v1::Message::new(header, config, stored.blockhash(), keys, instructions);
    v1::Message::try_compile_with_config(&payer, ixs, stored.blockhash(), config);
    message.lifetime_specifier = stored.blockhash();
    Transaction::sign(tx, signers, stored.blockhash());
    tx.sign(signers, stored.blockhash());
}`,
      'query.rs': `use solana_client::blockhash_query::BlockhashQuery;
fn query(key: Pubkey) {
    BlockhashQuery::new(None, false, Some(key));
    BlockhashQuery::new(None, false, None);
}`,
    }, { 'sign.rs': { CRITICAL: [5, 6, 7, 8, 9], INFO: [4] }, 'query.rs': { HIGH: [3] } });
  });

  it('survives a shallow 512-alias chain and discloses truncated forwarding in both languages', (t) => {
    const aliases = (size: number, keyword: string) =>
      Array.from({ length: size }, (_, i) => `${keyword} v${i + 1} = v${i};`).join('\n');
    check(t, {
      'alias.ts': `import { setTransactionMessageLifetimeUsingDurableNonce as v0 } from '@solana/kit';
${aliases(512, 'const')}
v512(config, message);`,
      'forward.ts': `import { TransactionMessage } from '@solana/web3.js';
function f(nonceHash) { const v0 = nonceHash;
${aliases(32, 'const')}
return new TransactionMessage({ recentBlockhash: v32 }); }`,
      'forward.rs': `use solana_message::Message;
fn f(nonce_hash: Hash) { let v0 = nonce_hash;
${aliases(32, 'let')}
Message::new_with_blockhash(ixs, None, &v32); }`,
      'safe.ts': `import { Transaction } from '@solana/web3.js';
export const build = (nonceInfo) => new Transaction({ nonceInfo });`,
    }, { 'safe.ts': { CRITICAL: [2] } }, 'critical', ['alias.ts', 'forward.ts', 'forward.rs']);
  });
});
