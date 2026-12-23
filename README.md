# simd0723-audit

Finds code in Solana repositories that breaks when [SIMD-0723][spec] removes durable nonce transactions. It reads
TypeScript, JavaScript and Rust, and reports text, JSON or SARIF.

It parses the code and follows values instead of matching words, so an Ethereum nonce, a login nonce or a comment about
nonces is not a finding.

```
$ simd0723-audit src
CRITICAL  dnt-lifetime-usage  Transaction lifetime depends on a durable nonce

  src/versioned.ts:22:5
    recentBlockhash: nonceAccount.nonce,
    why  A durable nonce value is used as the blockhash; after SIMD-0723 only a recent blockhash is
         a valid lifetime, so this transaction fails with BlockhashNotFound.
    fix  If signing and sending fit inside the blockhash window, use a fresh blockhash instead. For
         offline or delayed signing, rotate the authority to a PDA, sign an authorization offline,
         [...]

SEVERITY  RULE                      FINDINGS  FILES  AFTER ACTIVATION
CRITICAL  dnt-lifetime-usage               2      1  fails with BlockhashNotFound
HIGH      dnt-rpc-or-offline-flow          2      1  the assumption stops holding
INFO      nonce-account-management         0      0  keeps working with a recent blockhash
```

## Install

Needs Node 22 or later. The package is not on npm yet, so do not run `npx simd0723-audit`: whoever registers that name
decides what it runs. `npx github:…` does not work either with npm 12, which refuses git dependencies. Install from a clone
instead:

```sh
git clone https://github.com/AlejoReyna/simd0723-audit
cd simd0723-audit
npm ci        # installs the locked dependencies and builds dist/
npm link      # puts simd0723-audit on your PATH
```

## Usage

```
simd0723-audit <path> [--format text|json|sarif] [--severity info|high|critical]
                      [--fail-on high|critical] [--ignore <glob>] [--allow-incomplete]
```

| Option | Default | |
| --- | --- | --- |
| `--format` | `text` | `json` and `sarif` go to stdout too |
| `--severity` | `info` | Lowest severity to show. Hidden findings still count for `--fail-on` |
| `--fail-on` | `high` | Lowest severity that makes the exit code 1 (`critical` with `--severity critical`) |
| `--ignore` | | Glob relative to `<path>` or to the working directory. A name without a slash matches anywhere. Repeatable |
| `--allow-incomplete` | off | Exit 0 instead of 2 when nothing was found but some files were not analysed in full |

| Exit code | |
| --- | --- |
| 0 | Nothing at or above `--fail-on`, and every file that matters was analysed in full. Also if there were no source files, with a notice |
| 1 | Findings at or above `--fail-on`, whether or not the audit was complete |
| 2 | The audit could not run (bad arguments, a missing path, an unreadable file, a report that cannot be written), or it found nothing but is [not complete](#coverage-notices) |

```sh
simd0723-audit . --severity high                             # hide INFO
simd0723-audit . --fail-on critical                          # fail only on code that stops working
simd0723-audit . --ignore tests --ignore '**/*.test.ts'      # skip test code
```

Every finding in the JSON output has `ruleId`, `severity`, `file`, `line`, `column`, `endColumn`, `snippet`,
`fingerprint`, `why` and `remediation`. Lines and columns start at 1, and columns count UTF-16 code units. With `json` and
`sarif`, stdout holds the report and nothing else; messages go to stderr.

### Coverage notices

A notice names a file that could hold a nonce flow and was not analysed in full:

| Notice | What to do |
| --- | --- |
| `larger than 2 MB`, `looks minified or bundled` | Audit the source it was built from, then `--ignore` it |
| `parsed with syntax errors` | Fix the file, or review it. The Rust grammar also rejects some valid code |
| `analysis budget exhausted`, `nested too deeply`, `parser or analysis failure` | Review the file |
| `symbolic link out of the audited directory` | Audit the directory it leads to |

An audit with a notice does not pass by itself: it exits 2 unless there are findings, the text report ends with
`INCOMPLETE`, JSON has `summary.complete: false`, and SARIF has `executionSuccessful: false` with the notices as
`toolExecutionNotifications`. After reviewing the files, `--ignore` them, or accept all gaps with `--allow-incomplete`.

## GitHub Actions

Replace `COMMIT` with the full SHA of the commit you reviewed.

```yaml
name: SIMD-0723
on: [push, pull_request]

permissions:
  contents: read
  security-events: write # to upload the results
  actions: read # for the upload in a private repository

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      # Outside the workspace, so that the audit does not read its own source.
      - name: Install simd0723-audit
        run: |
          git init --quiet "$RUNNER_TEMP/simd0723-audit"
          cd "$RUNNER_TEMP/simd0723-audit"
          git fetch --quiet --depth 1 https://github.com/AlejoReyna/simd0723-audit COMMIT
          git checkout --quiet FETCH_HEAD
          npm ci
      # Fails the job on CRITICAL or HIGH findings (exit code 1) and on an incomplete audit (2).
      - run: node "$RUNNER_TEMP/simd0723-audit/dist/cli.js" . --format sarif > simd0723.sarif
      - uses: github/codeql-action/upload-sarif@v4
        if: success() || failure()
        with:
          sarif_file: simd0723.sarif
```

The upload step runs even when the audit fails the job, so the findings still reach code scanning. A private repository
needs GitHub Code Security for that. Code scanning shows `CRITICAL` and `HIGH` findings with those severities, and `INFO` as
notes. For a plain gate with a readable log, drop `--format sarif > simd0723.sarif`, the upload step and the
`security-events` and `actions` permissions.

## Rules

| Severity | Rule | What it finds | After activation |
| --- | --- | --- | --- |
| `CRITICAL` | `dnt-lifetime-usage` | Code that builds, signs or requires a durable nonce transaction | Fails with `BlockhashNotFound` |
| `HIGH` | `dnt-rpc-or-offline-flow` | Code that fetches a nonce to use as a lifetime, or that simulates, confirms, retries, stores or parses transactions assuming a nonce keeps them valid | The assumption stops holding |
| `INFO` | `nonce-account-management` | Code that creates, reads, advances, authorizes or withdraws from a nonce account | Keeps working with a recent blockhash |

What triggers them:

| | JavaScript and TypeScript | Rust |
| --- | --- | --- |
| `CRITICAL` | `nonceInfo` with a stored nonce<br>A nonce value as `recentBlockhash`, `lifetimeToken` or `lifetimeSpecifier`, or passed to a builder that uses it as one<br>`SystemProgram.nonceAdvance` or `getAdvanceNonceAccountInstruction` as instruction 0 with a nonce value as blockhash<br>`setTransactionMessageLifetimeUsingDurableNonce`<br>Assertions requiring a durable lifetime | A nonce hash as the blockhash of `Transaction::new_signed_with_payer`, `Transaction::sign`, `Message::new_with_blockhash`, `v0::Message::try_compile` and similar<br>`v1::Message::new` and `try_compile_with_config` with a stored nonce<br>`advance_nonce_account` as instruction 0 with a nonce hash as blockhash |
| `HIGH` | Routing on `isTransactionMessageWithDurableNonceLifetime` or `isDurableNonceTransaction`<br>`getNonce`, `getNonceAndContext`, `fetchNonce` when the value is used, not just displayed<br>`confirmTransaction` with a nonce strategy, `sendAndConfirmDurableNonceTransactionFactory`<br>Handling `TransactionExpiredNonceInvalidError` or Kit's nonce errors<br>Simulating or serializing a transaction with a nonce lifetime<br>RPC code that branches on flags like `useDurableNonce`<br>Payload types that carry a transaction and its nonce | `nonce_utils::get_account` when the nonce is used, not just displayed<br>`uses_durable_nonce`, `get_nonce_pubkey_from_instruction`<br>`BlockhashQuery` and `Source::NonceAccount`<br>`NONCE_ARG`, `nonce_args`<br>Simulating or serializing a transaction with a nonce lifetime<br>RPC code that branches on flags like `use_nonce`<br>Payload structs that carry a transaction and its nonce |
| `INFO` | `SystemProgram.createNonceAccount`, `nonceInitialize`, `nonceAuthorize`, `nonceWithdraw`<br>`NonceAccount.fromAccountData`<br>The `@solana-program/system` equivalents | `create_nonce_account`, `authorize_nonce_account`, `withdraw_nonce_account`<br>`nonce::State`, `nonce::state::Data`<br>`SystemInstruction::*NonceAccount` |

`AdvanceNonceAccount` is not a problem in itself, so its severity follows the transaction it is in:

- `CRITICAL` as instruction 0 with a nonce value as the blockhash
- `HIGH` as instruction 0 when the code does not show where the blockhash comes from
- `INFO` with a recent blockhash, or behind another instruction

The same distinction applies to web3.js `nonceInfo` and Rust `Message::new_with_nonce`. The Rust constructor inserts
an advance instruction. The hash supplied when building or signing the transaction determines its lifetime.
A base58 literal alone leaves the source unknown. A guard that rejects durable transactions needs no migration.

### SDK versions

The rules follow names and types, not version numbers. They cover the nonce APIs of these releases, the latest on
2026-12-23, and the older names listed above:

| | |
| --- | --- |
| JavaScript | `@solana/web3.js` 1.99 and 3.2, `@solana/kit` 8.7, `@solana-program/system` 0.16. `Connection` and `web3` re-exported by `@coral-xyz/anchor` 0.32 and `@anchor-lang/core` 1.2 |
| Rust | `solana-sdk` 5.0, `solana-message` 6.0, `solana-nonce` 3.4, `solana-system-interface` 3.3, `solana-rpc-client-nonce-utils` 5.0 beta, and the same modules re-exported by `anchor-client` |

An API that a later release adds is not known to the rules.

## What SIMD-0723 breaks and what it does not

A durable nonce transaction (DNT) has `AdvanceNonceAccount` as instruction 0 **and** a stored nonce value where a recent
blockhash would go. SIMD-0723 stops accepting that value. It does not change the instructions.

| | After activation |
| --- | --- |
| A DNT | Rejected with `TransactionError::BlockhashNotFound`. No fee is charged, and a block containing one is invalid |
| A DNT signed before activation that has not landed | The same. It can never become valid again |
| Any other transaction | As today: its blockhash (`LifetimeSpecifier` in v1 messages) can be at most 151 blockhashes old |
| `InitializeNonceAccount`, `AdvanceNonceAccount`, `AuthorizeNonceAccount`, `WithdrawNonceAccount` | Unchanged in a transaction with a recent blockhash, even an advance as instruction 0 |
| Existing nonce accounts, and paying fees from them | Unchanged |

**Status on 2026-12-23:** merged into the SIMD repository on 2026-12-22 as a Draft, with no feature gate or activation date
yet. Some coverage describes earlier drafts, which also disabled nonce instructions and named 2027-05-05 as the earliest
mainnet date. The merged text does neither.

## Migrating

If signing and sending fit inside the blockhash window (151 blockhashes, about a minute), use a fresh blockhash.

For offline or delayed signing, the proposal points to programs that verify signatures onchain:

1. Rotate ownership and authorities to a PDA of the program.
2. Sign an authorization offline.
3. Have a relayer submit it in an ordinary transaction with a recent blockhash. The program verifies the signature and runs
   the approved instructions through CPI.

**A failed transaction does not revoke an authorization.** A failed DNT used up its nonce. Here everything rolls back, and
the same authorization can still land later. Each one needs an expiry and a way to revoke it, both checked onchain.

| Program | Status on 2026-12-23 |
| --- | --- |
| [Programmatic Signer][ps] (`solana-program/programmatic-signer`, formerly `ed25519-programmatic-signer`) | Devnet only, upgradeable by a single key, not fully audited |
| [Vector][vector] (`blueshift-gg/vector`) | Release candidates only, no completed audit. Its README says Vector 2.0 is not deployed, but an upgradeable program is live at its address on mainnet (a single key can replace it) and devnet |

Check both again before moving anything of value. The Solana Foundation has [migration examples][examples] for each, in
Rust and TypeScript.

Before activation, land or re-authorize everything already signed. `WithdrawNonceAccount` still closes old nonce accounts
afterwards.

## Limits

A clean report means nothing was found, not that nothing is affected.

- When the origin of a value is out of sight, the analyser can infer a nonce from a name like `nonceHash`.
- Analysis has depth and work limits. A [coverage notice](#coverage-notices) identifies any file where it stopped early.
- Whether an instruction can come first is read from the code's structure. An `if` counts as able to go either way, and a
  loop or callback as running at least once.
- JavaScript is followed across files through `import` and `require` of relative paths, `@/`, `~/` or `src/` aliases and
  packages in the same repository, but not through other `tsconfig` paths or dynamic `import()`. Rust is analysed file by
  file. Where the trail ends, a nonce is still reported as `HIGH` where it is fetched.
- `getNonce()` counts only on something typed, created or named as a connection, because Ethereum signers and login APIs
  have a method of that name too.
- Shell scripts that call `solana --nonce`, and other languages, are not read.
- Test code is audited like any other code, and so is the source of Programmatic Signer and Vector themselves: their own
  nonces can be reported as `CRITICAL` there.
- Tested on macOS and Linux. Paths are handled for Windows too, but that has not been tested.
- Skipped: `node_modules`, version control and cache folders; `target`, `dist`, `build`, `out` and `coverage` beside the
  manifest that produces them; crates copied in by `cargo vendor`; `.d.ts` and `.min.js` files; extensions that are not in
  lower case. Nothing reports these.
- Files over 2 MB, minified JavaScript and code nested hundreds of levels deep are not analysed. The report lists the ones
  that mention nonces.

## Development

Running the tests needs Node 22.18 or later, which runs TypeScript as it is.

```sh
npm test                              # builds, then tests the sources and dist/cli.js
SIMD0723_CLI=dist/cli.js npm test     # also runs test/cli.test.ts on the build
npm run test:package                  # packs, installs the tarball elsewhere and tests that; needs the npm registry
```

`test/fixtures/affected` holds code that must be reported, and `test/fixtures/unaffected` code that must not. Expected
findings are written on the line they belong to, and the tests fail on a missing or an extra one:

```ts
recentBlockhash: nonceAccount.nonce, //~ CRITICAL durable nonce value is used as the blockhash
```

## License

[MIT](LICENSE). The vendored Rust grammar is MIT too, under [its own notice](grammars/LICENSE-tree-sitter-rust).

[spec]: https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0723-remove-durable-nonces.md
[ps]: https://www.solana-program.com/docs/programmatic-signer
[vector]: https://github.com/blueshift-gg/vector
[examples]: https://github.com/solana-foundation/upgrades-examples/tree/main/nonce-migration
