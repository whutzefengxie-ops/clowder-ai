import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverModelCatalog } from '@clowder-ai/agent-access/runtime/discover-model-catalog';
import {
  createAgentAccessModelCatalogDiscovery,
  createAgentAccessModelCatalogGeneration,
} from '../dist/domains/plugin/agent-access/model-catalog.js';
import { createCatalogCache } from '../dist/routes/runtime-catalog-route.js';

const ref = { pluginId: 'local.agent-claude-code-sdk-candidate', contributionId: 'claude-sdk' };
const target = {
  kind: 'claude',
  command: 'owned-offline-cli',
  args: [],
  cwd: '/fixture-project',
  model: 'selected-model',
};
const inventory = {
  readCurrentAuthority: async () => ({
    instance: {
      pluginInstanceId: 'agent-access-fixture',
      packageDigest: 'fixture-digest',
      lifecycleRevision: 1,
      activationState: 'enabled',
      runtimeState: 'healthy',
    },
  }),
};

test('Claude catalog retains independent plugin settings when native model discovery returns no models', async () => {
  let activation = 'candidate-1';
  const claude = {
    async catalogGeneration(plugin) {
      assert.deepEqual(plugin, ref);
      return activation;
    },
    async catalog(plugin, scope) {
      assert.deepEqual(plugin, ref);
      assert.deepEqual(scope, { cwd: target.cwd, command: target.command });
      return {
        models: [],
        settings: {
          model: 'offline-model',
          effortLevel: 'low',
          modelSettings: {
            'offline-model': { effortLevel: 'high' },
            'selected-model': { effortLevel: 'medium' },
          },
        },
      };
    },
  };
  const runtime = {
    async invoke(_instance, operation, payload) {
      assert.equal(operation, 'discoverModelCatalog');
      return discoverModelCatalog(payload);
    },
  };
  const generation = createAgentAccessModelCatalogGeneration(inventory, claude);
  const discover = createAgentAccessModelCatalogDiscovery(inventory, runtime, claude);
  const cache = createCatalogCache(discover);
  const first = await generation('claude');
  const result = await cache(first, { ...target, generation: first });
  assert.equal(result.status, 'unavailable');
  assert.equal(result.defaultModel, 'offline-model');
  assert.equal(result.defaultEffort, 'high');
  assert.equal(result.selectedEffort, 'medium');
  assert.equal(result.defaultModelSource, 'tool_config');
  activation = undefined;
  assert.equal(await generation('claude'), undefined);
  assert.equal(await discover(target), undefined);
  activation = 'candidate-2';
  assert.notEqual(await generation('claude'), first);
  assert.equal(await discover({ ...target, generation: first }), undefined);
});
