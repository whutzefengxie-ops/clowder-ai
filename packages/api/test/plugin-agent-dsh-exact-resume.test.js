import assert from 'node:assert/strict';
import test from 'node:test';
import { AcpProtocolError } from '@clowder-ai/agent-access/runtime/acp/AcpClient';
import { SessionImplementationRegistry } from '../dist/domains/cats/services/agents/session-contract/implementation-registry.js';
import { RegisteredSessionAgentService } from '../dist/domains/cats/services/agents/session-contract/registered-session-agent-service.js';
import { createAgentAdapterAccess } from '../dist/domains/plugin/declared/agent-adapter-access.js';
import { createAgentAdapterAcpRuntime } from '../dist/domains/plugin/declared/agent-adapter-native/agent-adapter-acp-runtime.js';

const pluginId = 'official.agent-dsh';
const contributionId = 'dsh';
const pinned = 'sha512-+Lr0Ims0+r4qLWmoNlrYx1/OFXKypj7NqTexOqgXfdX8TJfQSj9vXWNOWZK/UR0v/n8mJ91/kwRlibgjb/k4cg==';
const cwd = process.cwd();
const role = 'dsh-fixture';
const saved = Object.freeze({
  projectRoot: cwd,
  config: Object.freeze({
    command: 'dsh.cmd',
    startupArgs: ['--profile', 'acp', '--patch', 'fixture.yml'],
    transport: 'stdio',
  }),
  environment: Object.freeze({ DSH_HOME: cwd }),
});

function fixture(t, { packageDigest = pinned, closeFails = false, useSavedRole = true } = {}) {
  const activation = new AbortController();
  t.after(() => activation.abort());
  const instance = {
    pluginId,
    packageDigest,
    pluginInstanceId: 'dsh-instance',
    lifecycleRevision: 1,
    activationState: 'enabled',
    runtimeState: 'healthy',
  };
  const packageRecord = { packageDigest, provenance: { kind: 'local-archive', packageName: '@clowder-ai/agent-dsh' } };
  const authority = { instance, packageRecord };
  const calls = [];
  const seen = [];
  const workerResumes = [];
  const acp = createAgentAdapterAcpRuntime(
    async () => ({
      cwd,
      client: {
        async resumeSession(id) {
          calls.push(['resume', id]);
          throw new AcpProtocolError(-32602, 'No such native session');
        },
        async newSession() {
          calls.push(['new']);
          return { sessionId: 'replacement' };
        },
        async close() {
          calls.push(['close']);
          if (closeFails) throw new Error('ACP process did not exit after forced shutdown');
        },
        async closeSession() {},
      },
    }),
    activation.signal,
  );
  const access = createAgentAdapterAccess(
    { readCurrentAuthority: async () => authority },
    {
      agentAdapter: () => ({ id: contributionId, protocolVersion: 1, operations: ['openSession', 'release'] }),
      agentAdapterPackageRoot: () => cwd,
      operationActivationSignal: () => activation.signal,
      async invoke(_instanceId, action, input, context) {
        assert.equal(action, 'openSession');
        workerResumes.push(input.resume);
        const result = await context.nativeRuntime.acp.open(
          { hostSessionId: input.sessionId, resumeNativeSessionId: input.resume?.nativeSessionId },
          context.signal,
        );
        return result.ok
          ? { ok: true, binding: { state: 'bound', nativeSessionId: result.nativeSessionId } }
          : { ...result, reason: 'DeepSeek Harness could not open the native session' };
      },
    },
    ({ hostSession }) => ({
      acp: {
        open(input, signal) {
          seen.push({
            nativeId: input.resumeNativeSessionId,
            policy: hostSession.resumePolicy,
            saved: hostSession.hostOptions?.registeredAcpLaunch,
          });
          return acp.open(input, signal, hostSession.resumePolicy === 'fail');
        },
      },
    }),
  );
  const registry = new SessionImplementationRegistry();
  const ref = { pluginId, contributionId };
  access.registerSession(authority, registry);
  const options = {
    invocationId: 'fixture-turn',
    hostSessionId: 'fixture-host',
    workingDirectory: cwd,
    ...(useSavedRole ? { registeredAcpLaunch: saved } : {}),
  };
  const service = new RegisteredSessionAgentService({ catId: role, ref, registry });
  return { calls, seen, workerResumes, service, provider: registry.resolve(ref, { catId: role }), options };
}

for (const closeFails of [false, true]) {
  test(`approved saved DSH does not replace a missing ID when shutdown ${closeFails ? 'times out' : 'succeeds'}`, async (t) => {
    const f = fixture(t, { closeFails });
    const events = await Array.fromAsync(
      f.service.invoke('must not prompt a replacement', { ...f.options, sessionId: 'original' }),
    );
    assert.deepEqual(f.calls, [['resume', 'original'], ['close']]);
    assert.deepEqual(
      events.map(({ type, errorCode }) => [type, errorCode]),
      [
        ['error', 'resume_unavailable'],
        ['done', 'resume_unavailable'],
      ],
    );
    assert.ok(events.every(({ metadata }) => !metadata?.sessionId));
    assert.deepEqual(f.seen, [{ nativeId: 'original', policy: 'fail', saved }]);
    assert.deepEqual(f.workerResumes, [{ nativeSessionId: 'original', onUnavailable: 'fail' }]);
  });
}

test('fresh, unapproved and absent saved-launch cases retain existing ACP open policy', async (t) => {
  for (const [config, resume] of [
    [{}, false],
    [{ packageDigest: 'unapproved' }, true],
    [{ useSavedRole: false }, true],
  ]) {
    const f = fixture(t, config);
    assert.deepEqual(
      await f.provider.openSession(
        {
          sessionId: 'fixture-host',
          cwd,
          instructions: 'fixture',
          hostOptions: f.options,
          ...(resume ? { resume: { nativeSessionId: 'original', onUnavailable: 'start_new' } } : {}),
        },
        new AbortController().signal,
      ),
      {
        ok: true,
        binding: { state: 'bound', nativeSessionId: 'replacement' },
        ...(resume ? { resumeFallback: { previousSessionId: 'original', reason: 'unavailable' } } : {}),
      },
    );
    assert.deepEqual(f.calls, resume ? [['resume', 'original'], ['close'], ['new']] : [['new']]);
    assert.equal(f.seen[0].policy, resume ? 'start_new' : undefined);
  }
});
