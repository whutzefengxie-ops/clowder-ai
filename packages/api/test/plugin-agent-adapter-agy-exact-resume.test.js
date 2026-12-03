import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionImplementationRegistry } from '../dist/domains/cats/services/agents/session-contract/implementation-registry.js';
import { RegisteredSessionAgentService } from '../dist/domains/cats/services/agents/session-contract/registered-session-agent-service.js';
import { createAgentAdapterAccess } from '../dist/domains/plugin/declared/agent-adapter-access.js';

const agy = { pluginId: 'official.agent-agy', contributionId: 'agy' };
const approved = 'sha512-MxS+2ASOVDBpjeqeX5hvZ68YiXsi1a/s6CghKRBV1d2K7y1/xSeUn/WEZvG8RkgUjItBKorndGVJ67Ju5lntyA==';
const dsh = { pluginId: 'official.agent-dsh', contributionId: 'dsh' };
const dshDigest = 'sha512-i5m/uoXoMQneEPicy3SCHNMROmYfZFFqMv8/I+ZrV2kwZGRArXKb79vGGi5M/uEoq63xAq+YfhfPjpu43b6RnA==';

function fixture(ref, packageDigest, originalAvailable = false) {
  const signal = new AbortController().signal;
  const packageName = ref === agy ? '@clowder-ai/agent-agy' : '@clowder-ai/agent-dsh';
  const instance = {
    pluginId: ref.pluginId,
    pluginInstanceId: 'fixture-instance',
    packageDigest,
    lifecycleRevision: 1,
    activationState: 'enabled',
    runtimeState: 'healthy',
  };
  const packageRecord = { provenance: { kind: 'local-archive', packageName } };
  const admission = { instance, packageRecord };
  const attempts = [];
  const adapter = createAgentAdapterAccess(
    { readCurrentAuthority: async () => admission },
    {
      agentAdapter: () => ({ id: ref.contributionId, operations: ['openSession'] }),
      operationActivationSignal: () => signal,
      invoke: async (_instance, action, input) => {
        assert.equal(action, 'openSession');
        attempts.push(input.resume);
        if (input.resume && !originalAvailable)
          return { ok: false, code: 'resume_unavailable', reason: 'Legacy state is unavailable' };
        return { ok: true, binding: { state: 'bound', nativeSessionId: input.resume?.nativeSessionId ?? 'fresh' } };
      },
    },
  );
  const registry = new SessionImplementationRegistry();
  adapter.registerSession(admission, registry);
  const provider = registry.resolve(ref, { catId: 'fixture-only' });
  assert.ok(provider);
  const service = new RegisteredSessionAgentService({ catId: 'fixture-only', ref, registry }).forInvocation();
  return { provider, service, signal, attempts };
}

test('the pinned invocation service retains the approved adapter resume policies', () => {
  const agyService = fixture(agy, approved).service;
  const unapprovedAgy = fixture(agy, 'unapproved-local-archive').service;
  const dshService = fixture(dsh, dshDigest).service;
  assert.equal(agyService.requiresExactSavedResume({}), true);
  assert.equal(unapprovedAgy.requiresExactSavedResume, undefined);
  assert.equal(dshService.requiresExactSavedResume({}), false);
  assert.equal(dshService.requiresExactSavedResume({ registeredAcpLaunch: {} }), true);
});

const oldNative = '27eec921-7770-4dee-8b5b-ac418a8379f0';
const savedResume = { nativeSessionId: oldNative, onUnavailable: 'start_new' };
const request = { sessionId: 'host-fixture', cwd: process.cwd(), instructions: 'fixture role', resume: savedResume };

test('official AGY retains the saved native ID when legacy state cannot be admitted', async () => {
  const { provider, signal, attempts } = fixture(agy, approved);
  const result = await provider.openSession(request, signal);
  assert.deepEqual(attempts, [{ nativeSessionId: oldNative, onUnavailable: 'fail' }]);
  assert.deepEqual(result, { ok: false, code: 'resume_unavailable', reason: 'Legacy state is unavailable' });
});

test('official AGY accepts the original ID and keeps the fresh-session path available', async () => {
  const { provider, signal, attempts } = fixture(agy, approved, true);
  const result = await provider.openSession(request, signal);
  assert.equal(result.binding.nativeSessionId, oldNative);
  assert.deepEqual(attempts, [{ nativeSessionId: oldNative, onUnavailable: 'fail' }]);
  const fresh = await provider.openSession({ ...request, sessionId: 'fresh-host', resume: undefined }, signal);
  assert.equal(fresh.binding.nativeSessionId, 'fresh');
  assert.equal(attempts.at(-1), undefined);
});

test('unapproved AGY archives retain their previous generic behavior', async () => {
  const { provider, signal, attempts } = fixture(agy, 'unapproved-local-archive');
  const result = await provider.openSession(request, signal);
  assert.deepEqual(attempts, [savedResume, undefined]);
  assert.equal(result.resumeFallback.previousSessionId, oldNative);
});

test('DSH keeps exact resume restricted to its saved ACP configuration', async () => {
  const { provider, signal, attempts } = fixture(dsh, dshDigest);
  await provider.openSession(request, signal);
  assert.deepEqual(attempts, [savedResume, undefined]);
  attempts.length = 0;
  const result = await provider.openSession({ ...request, hostOptions: { registeredAcpLaunch: {} } }, signal);
  assert.deepEqual(attempts, [{ nativeSessionId: oldNative, onUnavailable: 'fail' }]);
  assert.equal(result.code, 'resume_unavailable');
});
