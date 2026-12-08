import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerAgentClientLibraryRoutes } from '../../dist/routes/agent-client-library-routes.js';

const ref = { pluginId: 'fixture.catalog', contributionId: 'fixture-tool' };
const catalog = {
  status: 'configured',
  defaultModel: 'fixture-default',
  defaultModelLabel: 'Fixture default',
  defaultEffort: 'high',
  effortOptions: [{ value: 'high', label: 'High' }],
  models: [
    { value: 'fixture-default', label: 'Fixture default', efforts: [{ value: 'high', label: 'High' }] },
    { value: 'fixture-selected', label: 'Fixture selected' },
  ],
};

function fixture(t, failCatalog = false) {
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('preHandler', async (request) => {
    request.sessionUserId = process.env.DEFAULT_OWNER_USER_ID ?? 'fixture-owner';
  });
  const projectRoot = tmpdir();
  const packageDigest = 'fixture-catalog-package';
  const clientId = 'fixture-tool';
  const command = join(projectRoot, 'fixture-catalog-binary');
  const catalogCalls = [];
  registerAgentClientLibraryRoutes(app, {
    projectRoot: () => projectRoot,
    discoverRuntimes: async (root) => {
      assert.equal(root, projectRoot);
      return { runtimes: [{ clientId, installed: true, command }], authenticationStatus: 'not_checked' };
    },
    inventory: {
      snapshot: async () => ({
        instances: [
          {
            pluginId: ref.pluginId,
            packageDigest,
            lifecycleState: 'installed',
            activationState: 'enabled',
            configReadiness: 'ready',
          },
        ],
        packages: [{ packageDigest, manifest: { pluginId: ref.pluginId, name: 'Fixture catalog' } }],
      }),
    },
    registry: {
      has: (candidate) => candidate.pluginId === ref.pluginId && candidate.contributionId === ref.contributionId,
    },
    agentAdaptersV2: {
      declaration: () => ({
        protocolVersion: 2,
        adapters: [{ id: ref.contributionId, clientId, carriers: ['cli'], operations: ['catalog'] }],
      }),
      options: async () => undefined,
      catalogGeneration: async () => 'fixture-stable-generation',
      catalog: async (target, input) => {
        catalogCalls.push({ target, input });
        if (failCatalog) throw new Error('fixture catalog unavailable');
        return catalog;
      },
    },
  });
  const query = (payload = {}) =>
    app.inject({
      method: 'POST',
      url: '/api/agent-providers/models',
      headers: { host: 'localhost' },
      remoteAddress: '127.0.0.1',
      payload: { ref: `plugin:${ref.pluginId}/${ref.contributionId}`, model: 'fixture-selected', ...payload },
    });
  return { catalogCalls, command, projectRoot, query };
}

test('a registered V2 catalog-only adapter supplies model and effort metadata to the library route', async (t) => {
  const { catalogCalls, command, projectRoot, query } = fixture(t);
  const response = await query();
  assert.equal(response.statusCode, 200, response.body);
  const { status, defaultModel, defaultModelLabel, defaultEffort, effortOptions, models } = response.json();
  assert.deepEqual({ status, defaultModel, defaultModelLabel, defaultEffort, effortOptions, models }, catalog);
  assert.equal(catalogCalls.length, 1);
  assert.deepEqual(catalogCalls[0].target, ref);
  assert.equal(catalogCalls[0].input.cwd, projectRoot);
  assert.equal(catalogCalls[0].input.command, command);
  assert.equal(catalogCalls[0].input.model, 'fixture-selected');
});

test('an explicit account never falls back to the local adapter catalog', async (t) => {
  const { catalogCalls, query } = fixture(t);
  const response = await query({ accountRef: 'fixture-explicit-account' });
  assert.deepEqual(response.json().models ?? [], []);
  assert.deepEqual(catalogCalls, []);
});

test('optional onboarding model discovery reports unavailable without failing the quick start', async (t) => {
  const { query } = fixture(t, true);
  const normal = await query();
  assert.equal(normal.statusCode, 409);
  const onboarding = await query({ onboarding: true });
  assert.equal(onboarding.statusCode, 200);
  assert.deepEqual(onboarding.json(), { status: 'unavailable', models: [], message: 'options_unavailable' });
});
