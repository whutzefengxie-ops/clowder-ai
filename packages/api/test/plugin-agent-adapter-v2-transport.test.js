import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionImplementationRegistry } from '../dist/domains/cats/services/agents/session-contract/implementation-registry.js';
import { createAgentAdapterV2Access } from '../dist/domains/plugin/declared/agent-adapter-v2-access.js';

test('an enabled executable adapter cannot register itself as a Host session transport', () => {
  const ref = { pluginId: 'local.example-adapter', contributionId: 'example' };
  const lifetime = new AbortController();
  const instance = { pluginId: ref.pluginId, pluginInstanceId: 'instance', packageDigest: 'digest' };
  const registry = new SessionImplementationRegistry();
  const access = createAgentAdapterV2Access(
    {},
    {
      agentAdapterV2: () => ({ id: ref.contributionId, protocolVersion: 2 }),
      operationActivationSignal: () => lifetime.signal,
    },
  );

  assert.equal(access.registerSession({ instance }, registry), undefined);
  assert.equal(registry.has(ref), false);
});
