import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureHostExecutionBoundary } from '../dist/domains/cats/services/agents/invocation/host-execution-boundary.js';
import { SessionChainStore } from '../dist/domains/cats/services/stores/ports/SessionChainStore.js';

test('old Host execution records cannot distinguish a reauthenticated account with the same reference', () => {
  const ref = 'isolated-ordinary-agy';
  const workspace = { workingDirectory: 'private-workspace', workingProjectRoot: 'private-project' };
  const common = {
    catConfig: { clientId: 'google' },
    workspace,
    projectRoot: 'private-project',
    resolvedAccount: { id: ref },
    effectiveAccountRef: ref,
    implementation: { key: 'builtin:agy-native' },
  };
  const boundaryAt = (accountRevision, credentialVersion) =>
    captureHostExecutionBoundary(
      { ...common, executionAccount: { accountRef: ref, accountRevision, credentialVersion } },
      'agy_stream_json',
    );
  const legacyBoundary = boundaryAt('isolated-old-account-revision', 'isolated-old-login-proof');
  const reassignedBoundary = boundaryAt('isolated-new-account-revision', 'isolated-new-login-proof');
  assert.deepEqual(legacyBoundary, reassignedBoundary);

  const store = new SessionChainStore();
  const owner = { userId: 'isolated-owner', catId: 'isolated-agy', threadId: 'isolated-thread' };
  const row = store.create(owner);
  const nativeId = '27eec921-7770-4dee-8b5b-ac418a8379f0';
  const switched = { ...legacyBoundary, implementationKey: 'plugin:official.agent-agy/agy' };
  assert.ok(store.bindHostExecutionBoundary(row.id, undefined, legacyBoundary));
  assert.equal(store.bindCliSessionId(row.id, nativeId).cliSessionId, nativeId);
  assert.equal(store.bindHostExecutionBoundary(row.id, nativeId, switched), null);
  assert.equal(store.get(row.id).cliSessionId, nativeId);
  assert.deepEqual(store.get(row.id).hostExecutionBoundary, legacyBoundary);
});
