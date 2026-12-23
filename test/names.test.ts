import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  describesDurableNonceTransaction,
  isNonceLifetimeFlag,
  isNonceLifetimeLabel,
  mentionsNonce,
  namesNonceValue,
  words,
} from '../src/names.ts';

function table<T>(check: (value: T) => boolean, accepted: T[], rejected: T[]): void {
  for (const value of accepted) assert.equal(check(value), true, `${JSON.stringify(value)} should match`);
  for (const value of rejected) assert.equal(check(value), false, `${JSON.stringify(value)} should not match`);
}

describe('names', () => {
  it('splits every casing into words', () => {
    for (const name of ['nonceAccountInfo', 'NonceAccountInfo', 'nonce_account_info', 'NONCE_ACCOUNT_INFO', 'nonce-account-info']) {
      assert.deepEqual(words(name), ['nonce', 'account', 'info']);
    }
    assert.deepEqual(words('parseRPCNonce2'), ['parse', 'rpc', 'nonce2']);
  });

  it('finds "nonce" as a word', () => {
    table(mentionsNonce, ['nonce', 'durableNonce', 'NONCE_ARG', 'nonceaccount', 'usedNonces'], ['noncentral', 'announce', 'nonchalant', 'once', '']);
  });

  it('tells whether a transaction uses a durable nonce from questions about a nonce', () => {
    table(
      isNonceLifetimeFlag,
      ['useDurableNonce', 'isNonceTx', 'is_nonce_transaction', 'uses_nonce', 'nonceEnabled', 'withNonceAccount'],
      ['nonce', 'nonceAccount', 'isValidNonce', 'nonceExpired', 'checkNonce', 'isDurable', 'hasOrders'],
    );
  });

  it('recognises labels for the kind of lifetime', () => {
    table(isNonceLifetimeLabel, ['durable_nonce', 'durable-nonce', 'durableNonce', 'Durable Nonce'], ['nonce', 'durable', 'a durable nonce is', 'durable_nonces_v2']);
  });

  it('tells the value of a nonce from its account and authority', () => {
    table<string[]>(
      namesNonceValue,
      [['nonce'], ['nonceValue'], ['durable_nonce', '1'], ['nonceAccount', 'nonce'], ['nonce_account', 'hash'], ['currentNonce']],
      [['nonceAccount'], ['noncePubkey'], ['nonce', 'authority'], ['nonce_ix'], ['nonceKeypair'], ['blockhash'], ['nonceCount'], []],
    );
  });

  it('recognises data shaped around a durable nonce transaction', () => {
    table<string[]>(
      describesDurableNonceTransaction,
      [
        ['nonceAccount', 'nonce'],
        ['nonce_account', 'recent_blockhash'],
        ['noncePubkey', 'serializedTransaction'],
        ['nonceAuthority', 'nonceValue'],
        ['durableNonce'],
      ],
      [
        ['nonce', 'signature'], // a signed login
        ['nonce', 'ciphertext'],
        ['nonce', 'to', 'value', 'transaction'], // an EVM transaction
        ['nonceAccount', 'lamports'],
        ['nonceAuthority', 'payer'],
      ],
    );
  });
});
