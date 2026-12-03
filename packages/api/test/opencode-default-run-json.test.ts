import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SessionImplementationRegistry } from '../src/domains/cats/services/agents/session-contract/implementation-registry.js';
import {
  RegisteredSessionAgentService,
  selectSessionAgentService,
} from '../src/domains/cats/services/agents/session-contract/registered-session-agent-service.js';
import { resolveRuntimeMemberSessionRef } from '../src/domains/plugin/declared/agent-adapter-official-clients.js';

const member = {
  clientId: 'opencode',
  carrier: 'cli',
  configurationSource: 'native_tool',
  defaultModel: 'qa/fixture',
  mcpSupport: false,
} as const;
const archive = { pluginId: 'local.agent-opencode-run-json-candidate', contributionId: 'opencode-run-json' };

test(
  'ordinary Windows OpenCode chooses the independent archive even while the plugin is missing',
  { skip: process.platform !== 'win32' },
  () => {
    const selected = resolveRuntimeMemberSessionRef(member);
    assert.deepEqual(selected, archive);

    const registry = new SessionImplementationRegistry();
    const service = selectSessionAgentService(
      selected,
      (ref) => new RegisteredSessionAgentService({ catId: 'old-opencode', registry, ref }),
      () => assert.fail('The legacy Host must stay idle when the default plugin is unavailable'),
    );
    const readOnly = { mode: 'read_only', replayDeniedToolNames: [] } as const;
    assert.notEqual(service.supportsToolExecutionPolicy?.(readOnly), true);
    assert.throws(() => service.implementationSnapshot(), /session_implementation_unavailable/);
    const stop = registry.register(archive, () => ({}) as never);
    const pinned = service.forInvocation();
    assert.equal(
      pinned.implementationSnapshot?.().key,
      'plugin:local.agent-opencode-run-json-candidate/opencode-run-json',
    );
    stop();
    assert.throws(() => pinned.implementationSnapshot?.(), /session_implementation_unavailable/);
    assert.throws(() => service.forInvocation().implementationSnapshot?.(), /session_implementation_unavailable/);
    assert.notEqual(service.supportsToolExecutionPolicy?.(readOnly), true);
  },
);

test('explicit ACP, manual native choice and unsupported OpenCode role settings retain their routes', () => {
  const acp = { pluginId: 'official.agent-opencode', contributionId: 'opencode' };
  const acpRef = 'plugin:official.agent-opencode/opencode';
  assert.deepEqual(resolveRuntimeMemberSessionRef({ ...member, carrier: 'acp' }, undefined, acpRef), acp);
  assert.equal(resolveRuntimeMemberSessionRef({ ...member, agentProvider: null }), undefined);
  assert.equal(resolveRuntimeMemberSessionRef({ ...member, mcpSupport: true }), undefined);
  assert.equal(resolveRuntimeMemberSessionRef({ ...member, defaultModel: '' }), undefined);
  assert.equal(resolveRuntimeMemberSessionRef({ ...member, executionApproval: 'ask_user' }), undefined);
  assert.equal(
    resolveRuntimeMemberSessionRef({
      ...member,
      cli: { command: 'opencode', outputFormat: 'json', defaultArgs: ['--attach', 'http://example.invalid'] },
    }),
    undefined,
  );
  assert.equal(resolveRuntimeMemberSessionRef({ ...member, accountRef: 'managed-elsewhere' }), undefined);
  assert.equal(
    resolveRuntimeMemberSessionRef({ ...member, cliConfigArgs: ['--attach https://example.invalid'] }),
    undefined,
  );
  assert.deepEqual(resolveRuntimeMemberSessionRef(member, acp), acp);
});
