import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { RedisClient } from '@cat-cafe/shared/utils';
import { AGENT_ACCESS_PLUGIN_ID, type AgentAccessCodexExecLaunch } from '@clowder-ai/agent-contract';
import { buildCodexExecLaunchArguments } from '../../agent-access-plugin/src/runtime/codex-exec-launch-arguments.js';
import {
  CodexAgentService,
  codexConfigObjectFromArgs,
} from '../src/domains/cats/services/agents/providers/CodexAgentService.js';
import { isCodexConfigObject } from '../src/domains/cats/services/agents/providers/codex-config-overrides.js';
import { AgentRegistry } from '../src/domains/cats/services/agents/registry/AgentRegistry.js';
import { FileProfileRepository } from '../src/domains/cats/services/profile/ProfileRepository.js';
import { InMemoryTurnExecutionStore } from '../src/domains/cats/services/stores/memory/InMemoryTurnExecutionStore.js';
import { MessageStore } from '../src/domains/cats/services/stores/ports/MessageStore.js';
import { ThreadStore } from '../src/domains/cats/services/stores/ports/ThreadStore.js';
import type { AgentServiceOptions } from '../src/domains/cats/services/types.js';
import { createRootMemberSessions } from '../src/domains/plugin/member-sessions/root.js';
import type { DormantPluginRuntimeComposition } from '../src/domains/plugin/runtime-composition.js';
import { FakeStorageRedis } from './helpers/fake-plugin-storage-redis.js';
import { memberSessionFixture } from './helpers/plugin-member-session-fixture.js';

test('root scoped Codex members require current Agent Access before starting protected exec', async (t) => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'member-root-codex-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  if (process.platform === 'win32') {
    // Model the POSIX owner-only workspace required by this existing carrier for this fixture only.
    const statSync = fs.statSync;
    const stat = t.mock.method(fs, 'statSync', (...args: Parameters<typeof statSync>) => {
      const result = statSync(...args);
      if (args[0] === workspace && typeof result?.mode === 'number') result.mode &= ~0o077;
      return result;
    });
    syncBuiltinESMExports();
    t.after(() => {
      stat.mock.restore();
      syncBuiltinESMExports();
    });
  }

  const f = memberSessionFixture();
  const scope = f.scope();
  const authority = {
    pluginInstanceId: 'agent-access',
    packageDigest: 'agent-access-package',
    lifecycleRevision: 7,
    activationState: 'disabled',
    runtimeState: 'healthy',
  };
  const plans: AgentAccessCodexExecLaunch[] = [];
  const runtime = {
    inventoryStore: {
      async readAuthority(id: string) {
        assert.equal(id, scope.pluginInstanceId);
        return {
          instance: { ...scope, lifecycleState: 'installed', activationState: 'enabled', configReadiness: 'ready' },
          packageRecord: { packageDigest: scope.packageDigest, packageState: 'installed', manifest: {} },
        };
      },
      async readCurrentAuthority(id: string) {
        assert.equal(id, AGENT_ACCESS_PLUGIN_ID);
        return { instance: { ...authority } };
      },
    },
    supervisor: {
      async invoke(id: string, method: string, payload: { client: string; launch: AgentAccessCodexExecLaunch }) {
        assert.equal(id, authority.pluginInstanceId);
        assert.equal(method, 'planCodexExec');
        assert.equal(payload.client, 'codex');
        plans.push(payload.launch);
        return buildCodexExecLaunchArguments(payload.launch);
      },
    },
  } as unknown as DormantPluginRuntimeComposition;
  const agents = new AgentRegistry();
  agents.register('codex', {
    invoke() {
      assert.fail('the ordinary registry service must never run for a scoped member');
    },
  });
  const root = createRootMemberSessions({
    redis: new FakeStorageRedis() as unknown as RedisClient,
    ownerUserId: scope.ownerUserId,
    projectRoot: workspace,
    agents,
    profiles: new FileProfileRepository({ dataDir: workspace, relationshipKeyForCat: () => 'maine-coon' }),
    threads: new ThreadStore(),
    messages: new MessageStore(),
    readMessageTargets: async () => [],
    turns: new InMemoryTurnExecutionStore(),
    pluginRuntime: () => runtime,
    invocationDeps: () => assert.fail('resource discovery must never invoke an agent'),
  });
  let service: CodexAgentService | undefined;
  const supportsToolExecutionPolicy = CodexAgentService.prototype.supportsToolExecutionPolicy;
  t.mock.method(
    CodexAgentService.prototype,
    'supportsToolExecutionPolicy',
    function (this: CodexAgentService, policy: Parameters<typeof supportsToolExecutionPolicy>[0]) {
      assert.equal(policy.mode, 'plugin_native');
      assert.equal(policy.pluginInstanceId, scope.pluginInstanceId);
      service = this;
      return supportsToolExecutionPolicy.call(this, policy);
    },
  );
  await f.owner(() => root.forInstance(scope).describe({ catId: 'codex' }), 'owner-member-discovery', false);
  assert.ok(service);
  const spawns: { args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const carrier: CodexAgentService = service;
  Object.assign(carrier, {
    l0CompilerFn: async ({ projection }: { projection: string }) => {
      assert.equal(projection, 'scoped-member');
      return 'fixture-scoped-identity';
    },
    spawnFn(_command: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) {
      spawns.push({ args, env: options.env });
      throw new Error('fixture_spawn');
    },
  });
  const options = {
    workingDirectory: workspace,
    signal: new AbortController().signal,
    callbackEnv: {
      CODEX_AUTH_MODE: 'api_key',
      CAT_CAFE_INVOCATION_ID: 'fixture-invocation',
      CAT_CAFE_CALLBACK_TOKEN: 'fixture-owner-execution-token',
    },
    accountEnv: { OPENAI_API_KEY: 'fixture-api-key' },
    toolExecutionPolicy: {
      mode: 'plugin_native',
      pluginInstanceId: scope.pluginInstanceId,
      contributionId: 'player-tools',
      memberSession: { sessionId: 'private-member-session', generation: 1, executionId: 'private-member-execution' },
    },
    pluginNativeLaunch: {
      assertCurrent: scope.assertCurrent,
      sandbox: { kind: 'scoped-member', workspaceRoot: workspace },
      server: {
        name: 'game',
        command: process.execPath,
        args: [join(workspace, 'protected-member-mcp.mjs')],
        env: { CLOWDER_PLUGIN_ACTION_TOKEN: 'fixture-delegated-mcp-token' },
        workingDirectory: workspace,
        transport: 'stdio',
      },
    },
  } satisfies AgentServiceOptions;
  const invoke = async (beforeProviderLaunch?: AgentServiceOptions['beforeProviderLaunch']) => {
    const errors: string[] = [];
    for await (const event of carrier.invoke('fixture-private-member-prompt', { ...options, beforeProviderLaunch })) {
      if (event.type === 'error' && event.error) errors.push(event.error);
    }
    return errors;
  };

  await assert.rejects(invoke(), /session_implementation_unavailable/);
  assert.deepEqual(spawns, [], 'disabled Agent Access must not launch with legacy arguments');
  assert.deepEqual(plans, []);

  authority.activationState = 'enabled';
  const replaced = await invoke(async () => {
    authority.lifecycleRevision++;
  });
  assert.deepEqual(replaced, ['session_implementation_unavailable']);
  assert.deepEqual(spawns, [], 'the superseded planner must not launch with its stale arguments');

  assert.deepEqual(await invoke(), ['fixture_spawn']);
  assert.equal(plans.length, 2);
  assert.equal(spawns.length, 1);
  for (const plan of plans) {
    assert.ok(plan.groups.tail);
    assert.ok(Object.values(plan.groups).every((group) => /^__CAT_CAFE_CODEX_GROUP_\w+__$/.test(group)));
    assert.deepEqual(Object.keys(plan).sort(), ['groups', 'readOnly']);
  }
  const [{ args, env }] = spawns;
  assert.deepEqual(args.slice(-2), ['--', '-']);
  assert.ok(args.includes('--ignore-user-config'));
  const config = codexConfigObjectFromArgs(args);
  assert.ok(isCodexConfigObject(config.mcp_servers));
  assert.deepEqual(Object.keys(config.mcp_servers), ['game']);
  assert.ok(isCodexConfigObject(config.mcp_servers.game));
  assert.deepEqual(config.mcp_servers.game.args, options.pluginNativeLaunch.server.args);
  assert.ok(isCodexConfigObject(config.features));
  assert.equal(config.features.hooks, false);
  assert.equal(env.CLOWDER_PLUGIN_ACTION_TOKEN, options.pluginNativeLaunch.server.env.CLOWDER_PLUGIN_ACTION_TOKEN);
  assert.equal(env.CAT_CAFE_CALLBACK_TOKEN, undefined);
});
