import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureMemberExecutionPreferences } from '../dist/domains/cats/services/agents/providers/member-execution-preferences.js';
import { AgentSessionBridgeService } from '../dist/domains/cats/services/agents/session-contract/AgentSessionBridgeService.js';
import { SessionImplementationRegistry } from '../dist/domains/cats/services/agents/session-contract/implementation-registry.js';
import { RegisteredSessionAgentService } from '../dist/domains/cats/services/agents/session-contract/registered-session-agent-service.js';
import { createAgentAdapterV2SessionProvider } from '../dist/domains/plugin/declared/agent-adapter-v2-session-provider.js';

test('a pinned V2 provider requires the Host to keep the saved native ID if the adapter cannot reopen it', async () => {
  const attempted = [];
  const activation = new AbortController();
  const provider = createAgentAdapterV2SessionProvider(
    async (action, params) => {
      if (action === 'describe') return { title: 'V2 fixture' };
      if (action === 'openSession') {
        attempted.push(params.resume);
        return { ok: false, code: 'resume_unavailable', reason: 'Original native session missing' };
      }
      assert.fail(`Unexpected operation: ${action}`);
    },
    activation.signal,
    false,
    'fixture',
  );
  const registry = new SessionImplementationRegistry();
  const ref = { pluginId: 'local.example-v2', contributionId: 'session' };
  registry.register(ref, () => provider);
  const service = new RegisteredSessionAgentService({ catId: 'fixture', ref, registry }).forInvocation();
  assert.equal(service.requiresExactSavedResume?.({}), true);

  const messages = await Array.fromAsync(
    service.invoke('resume', { invocationId: 'resume-turn', hostSessionId: 'saved-host', sessionId: 'saved-native' }),
  );
  assert.deepEqual(attempted, [{ nativeSessionId: 'saved-native', onUnavailable: 'fail' }]);
  assert.ok(messages.some((event) => event.type === 'error' && event.errorCode === 'resume_unavailable'));
});

test('live V2 options resolve the frozen thread override against each turn model and role default', async () => {
  const opened = [];
  const turns = [];
  const provider = createAgentAdapterV2SessionProvider(
    async (action, params) => {
      if (action === 'describe')
        return { title: 'Fixture', applies: { prompt: 'live', tools: 'restart', model: 'live', options: 'live' } };
      if (action === 'openSession') {
        opened.push(params);
        return { ok: true, binding: { state: 'bound', nativeSessionId: 'exact-native' } };
      }
      if (action === 'startTurn') {
        turns.push(params);
        return (async function* () {
          yield { type: 'done', outcome: 'completed' };
        })();
      }
      assert.fail(`Unexpected operation: ${action}`);
    },
    new AbortController().signal,
    false,
  );
  const bridge = new AgentSessionBridgeService({
    catId: 'fixture',
    provider,
    passHostOptions: true,
    resolveHostSession: () => ({ sessionId: 'exact-host' }),
  });
  const cases = [
    ['gpt-5.2', 'managed_account', 'low', 'low'],
    ['gpt-5.2', 'managed_account', 'ultra', 'xhigh'],
    ['gpt-5.6', 'managed_account', 'ultra', 'ultra'],
    ['gpt-5.6', 'managed_account', undefined, 'xhigh'],
    ['gpt-5.6', 'native_tool', undefined, ''],
  ];
  for (const [index, [model, configurationSource, reasoningEffortOverride]] of cases.entries()) {
    const executionPreferences = captureMemberExecutionPreferences(
      'fixture',
      { clientId: 'openai', configurationSource },
      model,
    );
    const messages = await Array.fromAsync(
      bridge.invoke('hello', {
        invocationId: `turn-${index}`,
        executionPreferences,
        ...(reasoningEffortOverride ? { reasoningEffortOverride } : {}),
      }),
    );
    assert.equal(messages.at(-1)?.metadata.sessionId, 'exact-native');
    assert.equal(messages.at(-1)?.errorCode, undefined);
  }
  assert.equal(opened.length, 1);
  assert.equal(opened[0].effort, 'xhigh');
  assert.deepEqual(
    turns,
    cases.map(([model, , , effort], index) => ({
      sessionId: 'exact-host',
      invocationId: `turn-${index}`,
      prompt: 'hello',
      model,
      effort,
    })),
  );
});
