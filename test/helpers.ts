import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { audit } from '../src/audit.ts';
import type { Severity } from '../src/types.ts';

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** Creates a throwaway directory with the given files, removed when the test ends. */
export function tree(t: TestContext, files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'simd0723-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** Where a single file has findings of a severity. The file must be analysed without a notice. */
export async function linesWith(t: TestContext, severity: Severity, file: string, code: string): Promise<number[]> {
  const { findings, notices } = await audit('.', { cwd: tree(t, { [file]: code }) });
  assert.deepEqual(notices, []);
  return findings.filter((finding) => finding.severity === severity).map(({ line }) => line);
}

/** One finding each, on line 2. */
export const CRITICAL_TS = `import { Transaction } from '@solana/web3.js';\nexport const build = (nonceInfo) => new Transaction({ nonceInfo });\n`;
export const HIGH_TS = `import { SystemProgram } from '@solana/web3.js';\nexport const lead = (accounts) => SystemProgram.nonceAdvance(accounts);\n`;
export const INFO_TS = `import { SystemProgram } from '@solana/web3.js';\nexport const close = (accounts) => SystemProgram.nonceWithdraw(accounts);\n`;
export const CRITICAL_RS = `use solana_message::Message;\npub fn build(ixs: &[Instruction], nonce_hash: Hash) -> Message { Message::new_with_blockhash(ixs, None, &nonce_hash) }\n`;
