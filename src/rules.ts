import type { Advice, RuleId, Severity } from './types.ts';

export interface Rule {
  id: RuleId;
  severity: Severity;
  title: string;
  description: string;
  /** What happens to matching code once the feature activates. */
  afterActivation: string;
}

export const SPEC_URL =
  'https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0723-remove-durable-nonces.md';

export const RULES: readonly Rule[] = [
  {
    id: 'dnt-lifetime-usage',
    severity: 'CRITICAL',
    title: 'Transaction lifetime depends on a durable nonce',
    description:
      'Builds, signs or requires a durable nonce transaction (DNT): AdvanceNonceAccount as instruction 0 with a stored nonce value in the blockhash field.',
    afterActivation: 'fails with BlockhashNotFound',
  },
  {
    id: 'dnt-rpc-or-offline-flow',
    severity: 'HIGH',
    title: 'RPC or offline-signing flow assumes durable nonce lifetimes',
    description:
      'Fetches a nonce to use as a lifetime, or simulates, confirms, retries, stores or parses transactions on the assumption that a durable nonce keeps them valid.',
    afterActivation: 'the assumption stops holding',
  },
  {
    id: 'nonce-account-management',
    severity: 'INFO',
    title: 'Nonce account management',
    description:
      'Creates, reads, advances, authorizes or withdraws from a nonce account. SIMD-0723 leaves these instructions and existing accounts unchanged.',
    afterActivation: 'keeps working with a recent blockhash',
  },
];

export const severityOf = (id: RuleId): Severity => RULES.find((rule) => rule.id === id)!.severity;

/** The spec's migration path. A failed transaction not being a revocation is from its Security Considerations. */
const DELAYED_SIGNING =
  'For offline or delayed signing, rotate the authority to a PDA, sign an authorization offline, and have a relayer ' +
  'submit a recent-blockhash transaction that verifies it onchain and executes via CPI (ed25519-programmatic-signer ' +
  'or blueshift-gg/vector; check audit and mainnet status first). Give each authorization an onchain expiry and ' +
  'revocation: a failed transaction does not revoke it.';

const critical = (why: string, firstStep: string): Advice => ({
  ruleId: 'dnt-lifetime-usage',
  why,
  remediation: `${firstStep} ${DELAYED_SIGNING}`,
});

const high = (why: string, firstStep: string): Advice => ({
  ruleId: 'dnt-rpc-or-offline-flow',
  why,
  remediation: `${firstStep} ${DELAYED_SIGNING}`,
});

const info = (why: string, remediation: string): Advice => ({ ruleId: 'nonce-account-management', why, remediation });

const USE_RECENT = 'If signing and sending fit inside the blockhash window, use a fresh blockhash instead.';

export const advice = {
  // ---- CRITICAL -------------------------------------------------------------------------------
  nonceInfo: critical(
    '`nonceInfo` gives this transaction a durable nonce lifetime, and SIMD-0723 rejects such transactions with BlockhashNotFound.',
    'Drop `nonceInfo`; if signing and sending fit inside the blockhash window, pass `blockhash` and `lastValidBlockHeight` instead.',
  ),
  nonceAsBlockhash: critical(
    'A durable nonce value is used as the blockhash; after SIMD-0723 only a recent blockhash is a valid lifetime, so this transaction fails with BlockhashNotFound.',
    USE_RECENT,
  ),
  advanceFirst: critical(
    'AdvanceNonceAccount as instruction 0 with a nonce value as blockhash is a durable nonce transaction, which SIMD-0723 rejects with BlockhashNotFound.',
    `Remove the advance instruction along with the nonce lifetime. ${USE_RECENT}`,
  ),
  setsNonceLifetime: (api: string) =>
    critical(
      `\`${api}\` gives the transaction a durable nonce lifetime, and SIMD-0723 rejects such transactions with BlockhashNotFound.`,
      USE_RECENT,
    ),
  requiresNonceLifetime: (api: string) =>
    critical(
      `\`${api}\` selects durable nonce transactions, which SIMD-0723 rejects with BlockhashNotFound, so the code path behind it can no longer land.`,
      'Remove the durable nonce path and require a blockhash lifetime.',
    ),

  // ---- HIGH -----------------------------------------------------------------------------------
  nonceConfirmation: (api: string) =>
    high(
      `\`${api}\` tracks a durable nonce transaction, which can never land once SIMD-0723 makes every transaction need a recent blockhash.`,
      'Confirm with the signature, blockhash and last valid block height, and rebuild on expiry.',
    ),
  fetchesNonceForLifetime: (api: string) =>
    high(
      `\`${api}\` fetches a nonce value that is used beyond account management; after SIMD-0723 it can no longer serve as a transaction lifetime.`,
      'Fetch a recent blockhash at send time instead.',
    ),
  nonceBlockhashSource: (api: string) =>
    high(
      `\`${api}\` can resolve the transaction blockhash from a nonce account, which SIMD-0723 no longer accepts as a lifetime.`,
      'Resolve the blockhash from the cluster only.',
    ),
  detectsNonceLifetime: (api: string) =>
    high(
      `\`${api}\` identifies durable nonce transactions so they can be handled differently, but none are valid after SIMD-0723.`,
      'Remove the special case and treat every transaction as blockhash-based.',
    ),
  nonceErrorHandling: (api: string) =>
    high(
      `\`${api}\` handles a durable nonce lifetime failure; after SIMD-0723 those transactions fail with BlockhashNotFound instead.`,
      'Handle BlockhashNotFound and rebuild with a fresh blockhash.',
    ),
  branchesOnNonce: high(
    'This RPC path branches on whether the transaction uses a durable nonce, and the nonce branch stops working after SIMD-0723.',
    'Collapse the branches onto the recent-blockhash path.',
  ),
  comparesNonce: high(
    'This compares the stored nonce to tell whether a durable nonce transaction can still land; after SIMD-0723 none can, whatever the account holds.',
    'Track the signature, blockhash and last valid block height instead.',
  ),
  simulatesNonceTransaction: high(
    'This simulates a durable nonce transaction, which RPC simulation and preflight reject with BlockhashNotFound after SIMD-0723.',
    'Simulate with a recent blockhash.',
  ),
  serializesNonceTransaction: high(
    'This serializes a durable nonce transaction for later signing or submission; one signed before SIMD-0723 activates can never become valid after it.',
    'Submit or re-authorize anything already signed before activation.',
  ),
  nonceLifetimeType: (api: string) =>
    high(
      `\`${api}\` types this code to durable nonce lifetimes, which no transaction can have after SIMD-0723.`,
      'Switch the signature to a blockhash lifetime.',
    ),
  noncePayload: (name: string) =>
    high(
      `\`${name}\` carries a durable nonce for use in a transaction, and SIMD-0723 makes every transaction that relies on one invalid.`,
      'Submit or re-authorize stored payloads before activation, then drop the nonce fields from the format.',
    ),
  nonceSigningArgs: (api: string) =>
    high(
      `\`${api}\` exposes durable nonce signing to users, and SIMD-0723 rejects the transactions it produces with BlockhashNotFound.`,
      'Retire these options from the signing flow.',
    ),
  advanceUnknownLifetime: high(
    'AdvanceNonceAccount may lead this transaction, but its blockhash is not visible here or has no known source, so check whether it uses a stored nonce that SIMD-0723 rejects with BlockhashNotFound.',
    'Trace the hash supplied at signing and keep the advance if the transaction uses a recent blockhash.',
  ),

  // ---- INFO -----------------------------------------------------------------------------------
  advanceWithRecent: info(
    'AdvanceNonceAccount itself is unchanged by SIMD-0723 and keeps working in a transaction with a recent blockhash, as here.',
    'No change required while it is sent with a recent blockhash.',
  ),
  advanceNotFirst: info(
    'AdvanceNonceAccount is unchanged by SIMD-0723 outside instruction 0 of a durable nonce transaction, so this keeps working with a recent blockhash.',
    'No change required while the transaction carries a recent blockhash.',
  ),
  createsNonceAccount: (api: string) =>
    info(
      `SIMD-0723 leaves \`${api}\` unchanged when it is sent with a recent blockhash, but the account it sets up can no longer extend a transaction's lifetime.`,
      'Keep using a recent blockhash here, and stop creating nonce accounts once nothing depends on durable nonces.',
    ),
  withdrawsNonceAccount: (api: string) =>
    info(
      `SIMD-0723 leaves \`${api}\` unchanged when it is sent with a recent blockhash.`,
      'Keep this with a recent blockhash: it is how legacy nonce accounts are withdrawn and closed.',
    ),
  managesNonceAccount: (api: string) =>
    info(
      `SIMD-0723 leaves \`${api}\` unchanged when it is sent with a recent blockhash.`,
      'No change required: keep sending it with a recent blockhash, and withdraw from nonce accounts you no longer need.',
    ),
  readsNonceAccount: (api: string) =>
    info(
      `SIMD-0723 changes neither existing nonce accounts nor nonce instructions, so reading them with \`${api}\` keeps working.`,
      'No change required for reading; transactions need a recent blockhash from the cluster, not the value stored in this account.',
    ),
} as const;
