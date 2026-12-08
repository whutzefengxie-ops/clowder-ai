import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerAgentAccessRoutes } from '../../dist/routes/agent-adapters/agent-access-routes.js';
import { catsRoutes } from '../../dist/routes/cats.js';
import { registerDshSetupRoutes } from '../../dist/routes/dsh-setup-route.js';

async function fixture(t, agentAdaptersV2, findDshDesktop, readCustomAcp = () => []) {
  const app = Fastify();
  t.after(() => app.close());
  const owner = process.env.DEFAULT_OWNER_USER_ID ?? 'owner-user';
  app.addHook('preHandler', async (request) => {
    request.sessionUserId = request.headers['x-test-session-user'];
  });
  const splitAuthorities = new Map();
  const calls = [];
  const routes = registerAgentAccessRoutes(app, {
    inventory: {
      readCurrentAuthority: async (id) => splitAuthorities.get(id),
    },
    agentAdaptersV2,
    findDshDesktop,
    readCustomAcp,
    runtime: {
      attemptInvoke: async (...args) => {
        calls.push(args);
        assert.fail('Discovery must never dispatch to the retired Worker');
      },
    },
  });
  registerDshSetupRoutes(app, {
    readDetection: routes.readDetection,
    readDshAdapterDesktop: routes.readDshAdapterDesktop,
    dshDesktopOnboardingOwned: routes.dshDesktopOnboardingOwned,
    audit: async () => {},
  });
  const request = (payload = {}, authorized = true) =>
    app.inject({
      method: 'POST',
      url: '/api/agent-access/v1/detect',
      remoteAddress: '127.0.0.1',
      headers: { host: 'localhost:3004', ...(authorized ? { 'x-test-session-user': owner } : {}) },
      payload,
    });
  return {
    calls,
    request,
    readClientDirectory: (actor) =>
      app.inject({
        url: '/api/agent-access/v1/clients',
        ...(actor ? { headers: { 'x-test-session-user': actor } } : {}),
      }),
    prepareDsh: (payload) =>
      app.inject({
        method: 'POST',
        url: '/api/cats/dsh-setup/prepare',
        remoteAddress: '127.0.0.1',
        headers: { host: 'localhost:3004', 'x-test-session-user': owner },
        payload: { revision: 'a'.repeat(64), provider: 'fixture', model: 'fixture', ...payload },
      }),
    setSplitAuthority: (id, value) => splitAuthorities.set(id, value),
    readDshConnectionGeneration: routes.readDshConnectionGeneration,
  };
}

test('the bundled client directory reads without the legacy Worker and keeps the session guard', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.readClientDirectory()).statusCode, 401);
  for (const actor of ['owner-user', 'another-session']) {
    const response = await f.readClientDirectory(actor);
    assert.equal(response.statusCode, 200, response.body);
    const directory = response.json();
    assert.deepEqual(directory.readiness, { state: 'ready' });
    assert.equal(directory.windowsPluginOnlyRouting, process.platform === 'win32');
    assert.deepEqual(directory.clients.map(({ id }) => id).sort(), [
      'a2a',
      'acp',
      'anthropic',
      'google',
      'kimi',
      'openai',
      'opencode',
    ]);
    assert.ok(directory.clients.every(({ label }) => label.length > 0));
    assert.equal(directory.clients.find(({ id }) => id === 'acp')?.label, 'ACP Client');
  }
  assert.deepEqual(f.calls, []);
});

for (const { pluginId, contributionId, clientId, carrier, title, requiresMemberProfile } of [
  {
    pluginId: 'official.agent-codex',
    contributionId: 'codex-app-server',
    clientId: 'openai',
    carrier: 'app_server',
    title: 'Codex App Server',
  },
  { pluginId: 'official.agent-a2a', contributionId: 'a2a', clientId: 'a2a', carrier: 'cli', title: 'HTTP A2A' },
  {
    pluginId: 'official.agent-agy',
    contributionId: 'agy',
    clientId: 'google',
    carrier: 'cli',
    title: 'Antigravity',
    requiresMemberProfile: true,
  },
]) {
  test(title + ' member detection projects its declared client without an ACP launcher', async (t) => {
    const ref = 'plugin:' + pluginId + '/' + contributionId;
    const instance = {
      pluginId,
      pluginInstanceId: pluginId + '-instance',
      packageDigest: pluginId + '-bytes',
      lifecycleRevision: 6,
      activationState: 'enabled',
      runtimeState: 'healthy',
      lifecycleState: 'installed',
    };
    const binding = {
      ref,
      pluginInstanceId: instance.pluginInstanceId,
      packageDigest: instance.packageDigest,
      lifecycleRevision: 6,
    };
    const f = await fixture(t, {
      list: async () => [binding],
      declaration: () => ({
        protocolVersion: 2,
        adapters: [{ id: contributionId, clientId, carriers: [carrier], operations: [] }],
      }),
      detectWithBinding: async () => ({ status: 'ready', binding }),
      describe: async () => ({ title }),
    });
    f.setSplitAuthority(pluginId, { instance });
    const found = (await f.request()).json();
    const { readiness, ...candidate } = found.candidates[0];
    assert.deepEqual(found.readiness, { state: 'ready' });
    assert.deepEqual(candidate, {
      id: ref,
      label: title,
      clientId,
      installed: true,
      memberCarriers: [carrier],
      models: [],
      ...(requiresMemberProfile && { onboardingEligible: false }),
    });
    assert.equal(readiness?.status, carrier === 'app_server' ? 'login_required' : undefined);
  });
}

test('member detection accepts an empty scan and rejects caller-selected search roots', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request({}, false)).statusCode, 401);
  assert.equal((await f.request({ projectRoot: '/request-supplied-root' })).statusCode, 400);
  assert.deepEqual((await f.request()).json(), { readiness: { state: 'ready' }, candidates: [] });
  assert.deepEqual(f.calls, []);
});

test('member discovery projects ready declarations alongside scoped saved ACP and reports failures independently', async (t) => {
  const kimi = { pluginId: 'official.agent-kimi', contributionId: 'kimi' };
  const ref = 'plugin:official.agent-kimi/kimi';
  const failingRef = 'plugin:test.discovery/failing';
  const instance = {
    pluginId: kimi.pluginId,
    packageDigest: 'kimi-bytes',
    pluginInstanceId: 'kimi-instance',
    lifecycleRevision: 1,
    lifecycleState: 'installed',
    activationState: 'enabled',
    runtimeState: 'healthy',
  };
  const binding = {
    ref,
    packageDigest: instance.packageDigest,
    pluginInstanceId: instance.pluginInstanceId,
    lifecycleRevision: 1,
  };
  const probes = [];
  let enabled = true;
  const custom = {
    id: 'acp:saved',
    label: 'Saved ACP',
    clientId: 'acp',
    installed: true,
    models: [],
    acp: { command: 'fixture-acp', startupArgs: [] },
  };
  const f = await fixture(
    t,
    {
      list: async () => (enabled ? [{ ...binding, ref: failingRef }, binding] : []),
      async detectWithBinding(target, { refresh }) {
        probes.push({ target, refresh });
        if (target.pluginId === 'test.discovery') throw Error('failed fixture');
        assert.deepEqual(target, kimi);
        return { status: 'ready', version: '2.6.3', binding };
      },
      describe: async () => ({ title: 'Kimi Code' }),
      declaration: () => ({
        protocolVersion: 2,
        adapters: [{ id: 'kimi', clientId: 'kimi', carriers: ['cli', 'acp'], operations: [] }],
      }),
    },
    undefined,
    () => [custom],
  );
  f.setSplitAuthority(kimi.pluginId, { instance });
  const result = (await f.request({ refresh: true })).json();
  assert.deepEqual(result, {
    readiness: { state: 'ready' },
    candidates: [
      custom,
      {
        id: ref,
        label: 'Kimi Code',
        clientId: 'kimi',
        installed: true,
        memberCarriers: ['cli', 'acp'],
        models: [],
        acp: { agentProvider: ref, command: 'plugin-agent', startupArgs: [] },
      },
    ],
    partialFailures: [{ id: failingRef }],
  });
  assert.ok(probes.some(({ target, refresh }) => target.pluginId === kimi.pluginId && refresh));
  instance.lifecycleRevision++;
  const superseded = (await f.request()).json();
  assert.deepEqual(superseded.candidates, [custom]);
  assert.deepEqual(superseded.partialFailures.map(({ id }) => id).sort(), [failingRef, ref].sort());
  enabled = false;
  assert.deepEqual((await f.request()).json().candidates, [custom]);
  assert.deepEqual(f.calls, []);
});

async function verifyDesktopOwnership(t, repacked) {
  const ref = 'plugin:official.agent-dsh/dsh';
  const command = 'C:/DSH/resources/runtime/cli/bin/dsh.cmd';
  const startupArgs = ['--profile', 'acp'];
  const saved = {
    id: 'acp:saved-dsh',
    label: 'DSH',
    clientId: 'acp',
    installed: true,
    models: [],
    acp: { command: 'fixture-acp', startupArgs: [] },
  };
  const instance = {
    pluginId: 'official.agent-dsh',
    pluginInstanceId: 'dsh-instance',
    packageDigest: 'sha512-fixture',
    lifecycleState: 'installed',
    lifecycleRevision: 1,
    activationState: 'enabled',
    runtimeState: 'healthy',
  };
  const binding = () => ({
    ref,
    pluginInstanceId: instance.pluginInstanceId,
    packageDigest: instance.packageDigest,
    lifecycleRevision: instance.lifecycleRevision,
  });
  const provenance = repacked
    ? { kind: 'local-archive' }
    : { kind: 'catalog', catalogId: 'official.agent-dsh', packageName: '@clowder-ai/agent-dsh' };
  let compatible = true;
  const f = await fixture(
    t,
    {
      list: async () => (instance.activationState === 'enabled' ? [binding()] : []),
      detectWithBinding: async (_target, { catalog }) => {
        assert.equal(catalog.pluginId, instance.pluginId);
        return { status: 'ready', binding: binding() };
      },
      describe: async () => ({ title: 'DSH' }),
      declaration: () => ({
        protocolVersion: 2,
        adapters: [{ id: 'dsh', clientId: 'acp', carriers: ['acp'], operations: [], implicitBinding: false }],
      }),
    },
    async () => ({
      command,
      startupArgs,
      state: compatible ? { status: 'ready', version: '0.2.0' } : { status: 'unavailable' },
    }),
    () => [saved],
  );
  f.setSplitAuthority(instance.pluginId, {
    instance,
    packageRecord: { packageDigest: instance.packageDigest, packageState: 'installed', provenance },
  });
  const enabled = (await f.request()).json();
  if (repacked) {
    assert.equal(await f.readDshConnectionGeneration(), undefined);
    assert.deepEqual(enabled.candidates, [saved]);
    assert.deepEqual(enabled.partialFailures, [{ id: ref }]);
    assert.equal((await f.request({ adapterRef: ref })).statusCode, 503);
    assert.deepEqual(f.calls, []);
    return;
  }
  assert.deepEqual(
    enabled.candidates.map(({ id }) => id),
    [saved.id, ref],
  );
  assert.equal(enabled.candidates.at(-1).acp.agentProvider, ref);
  assert.deepEqual((await f.prepareDsh({ runtimeId: 'dsh' })).json(), { error: 'dsh_setup_adapter_required' });

  const initialGeneration = await f.readDshConnectionGeneration();
  assert.ok(initialGeneration);
  instance.activationState = 'disabled';
  instance.runtimeState = 'stopped';
  instance.lifecycleRevision++;
  assert.equal(await f.readDshConnectionGeneration(), undefined);
  assert.deepEqual((await f.request()).json().candidates, [saved]);
  assert.deepEqual((await f.prepareDsh({ runtimeId: 'dsh' })).json(), { error: 'dsh_setup_adapter_required' });

  instance.activationState = 'enabled';
  instance.runtimeState = 'healthy';
  instance.lifecycleRevision++;
  const currentGeneration = await f.readDshConnectionGeneration();
  assert.ok(currentGeneration);
  assert.notEqual(currentGeneration, initialGeneration);
  assert.equal((await f.request()).json().candidates.at(-1).id, ref);
  compatible = false;
  const incompatible = (await f.request()).json();
  assert.deepEqual(incompatible.candidates, [saved]);
  assert.deepEqual(incompatible.partialFailures, [{ id: ref }]);
  assert.deepEqual(f.calls, []);
}

test('a compatible trusted DSH adapter owns Desktop onboarding across disable and enable', (t) =>
  verifyDesktopOwnership(t, false));

test('a local DSH archive cannot claim the official Desktop discovery entry', (t) => verifyDesktopOwnership(t, true));

test('selected stable detection keeps the external candidate shape and rejects a replaced generation', async (t) => {
  const ref = 'plugin:portable.fixture/skill';
  const instance = {
    pluginId: 'portable.fixture',
    pluginInstanceId: 'portable-instance',
    packageDigest: 'sha512-fixture',
    lifecycleRevision: 1,
    activationState: 'enabled',
    runtimeState: 'healthy',
    lifecycleState: 'installed',
  };
  const binding = {
    ref,
    pluginInstanceId: instance.pluginInstanceId,
    packageDigest: instance.packageDigest,
    lifecycleRevision: instance.lifecycleRevision,
  };
  let replaced = false;
  const f = await fixture(t, {
    list: async () => [],
    detectWithBinding: async () => ({ status: 'ready', version: '1.2.3', binding }),
    describe: async () => {
      if (replaced) instance.lifecycleRevision++;
      return { title: 'Portable Fixture' };
    },
  });
  f.setSplitAuthority(instance.pluginId, { instance });
  const selected = await f.request({ adapterRef: ref });
  assert.equal(selected.statusCode, 200, selected.payload);
  assert.deepEqual(selected.json(), {
    readiness: { state: 'ready' },
    candidates: [{ id: 'skill', label: 'Portable Fixture', state: { status: 'ready', version: '1.2.3' } }],
    adapterOrigin: binding,
  });
  replaced = true;
  const superseded = await f.request({ adapterRef: ref });
  assert.equal(superseded.statusCode, 503);
  assert.deepEqual(superseded.json(), { readiness: { state: 'unavailable' }, candidates: [] });
});

test('native runtime compatibility discovery forwards the current operator and keeps the official Desktop candidate', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const official = { id: 'plugin:official.agent-dsh/dsh', dshDesktop: true };
  const nativeDesktop = { id: 'dsh', dshDesktop: true };
  const saved = { id: 'acp:saved' };
  let scans = 0;
  await app.register(catsRoutes, {
    dshDesktopOnboardingOwned: async () => true,
    nativeRuntimeDiscovery: async (projectRoot, refresh, request, reply, operator) => {
      assert.ok(projectRoot);
      assert.equal(refresh, true);
      assert.equal(request.method, 'GET');
      assert.equal(reply.request, request);
      assert.equal(operator, 'catalog-fixture');
      scans++;
      return { authenticationStatus: 'local_checked', runtimes: [nativeDesktop, official, saved] };
    },
  });
  const url = '/api/cats/native-runtimes?refresh=1';
  assert.equal((await app.inject(url)).statusCode, 401);
  assert.equal(scans, 0);
  const authed = await app.inject({ url, headers: { 'x-cat-cafe-user': 'catalog-fixture' } });
  assert.equal(authed.statusCode, 200, authed.body);
  assert.deepEqual(authed.json(), { authenticationStatus: 'local_checked', runtimes: [official, saved] });
  assert.equal(scans, 1);
});

test('official Claude CLI discovery recognizes local gateway settings without exposing credentials', async (t) => {
  assert.equal(process.env.CAT_CAFE_TEST_SANDBOX, '1');
  const home = mkdtempSync(join(tmpdir(), 'claude-gateway-settings-fixture-'));
  const previous = process.env;
  process.env = { ...previous, CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' };
  t.after(() => {
    process.env = previous;
  });
  const pluginId = 'official.agent-claude-code';
  const contributionId = 'claude-code';
  const ref = 'plugin:official.agent-claude-code/claude-code';
  const instance = {
    pluginId,
    pluginInstanceId: 'fixture-claude-cli',
    packageDigest: 'fixture-claude-bytes',
    lifecycleRevision: 1,
    activationState: 'enabled',
    runtimeState: 'healthy',
    lifecycleState: 'installed',
  };
  const binding = {
    ref,
    pluginInstanceId: instance.pluginInstanceId,
    packageDigest: instance.packageDigest,
    lifecycleRevision: instance.lifecycleRevision,
  };
  const f = await fixture(t, {
    list: async () => [binding],
    declaration: () => ({
      protocolVersion: 2,
      adapters: [{ id: contributionId, clientId: 'anthropic', carriers: ['cli'], operations: [] }],
    }),
    detectWithBinding: async () => ({ status: 'login-required', binding }),
    describe: async () => ({ title: 'Claude Code' }),
  });
  f.setSplitAuthority(pluginId, { instance });
  const candidate = async () => (await f.request()).json().candidates[0];
  assert.equal((await candidate()).readiness.status, 'login_required');
  writeFileSync(
    join(home, 'settings.json'),
    JSON.stringify({
      env: {
        ANTHROPIC_BASE_URL: 'https://fixture-gateway.invalid',
        ANTHROPIC_AUTH_TOKEN: 'fixture-private-token',
        ANTHROPIC_MODEL: 'fixture-native-model',
      },
    }),
  );
  const configured = await candidate();
  assert.equal(configured.readiness.status, 'configured');
  assert.equal(configured.configuredModel, 'fixture-native-model');
  assert.doesNotMatch(JSON.stringify(configured), /fixture-private-token|fixture-gateway\.invalid/);
});

test('a custom provider config readies the Codex CLI while App Server still needs its own profile', async (t) => {
  assert.equal(process.env.CAT_CAFE_TEST_SANDBOX, '1');
  const home = mkdtempSync(join(tmpdir(), 'codex-carrier-readiness-'));
  const previous = process.env;
  process.env = { ...previous, CODEX_HOME: home, ProgramData: home };
  t.after(() => {
    process.env = previous;
  });
  const pluginId = 'official.agent-codex';
  const instance = {
    pluginId,
    pluginInstanceId: 'fixture-codex',
    packageDigest: 'fixture-codex-bytes',
    lifecycleRevision: 1,
    activationState: 'enabled',
    runtimeState: 'healthy',
    lifecycleState: 'installed',
  };
  const carriers = ['cli', 'app_server'];
  const ids = ['codex', 'codex-app-server'];
  const bindings = ids.map((id) => ({
    ref: 'plugin:' + pluginId + '/' + id,
    pluginInstanceId: instance.pluginInstanceId,
    packageDigest: instance.packageDigest,
    lifecycleRevision: 1,
  }));
  const f = await fixture(t, {
    list: async () => bindings,
    declaration: () => ({
      protocolVersion: 2,
      adapters: ids.map((id, index) => ({ id, clientId: 'openai', carriers: [carriers[index]], operations: [] })),
    }),
    detectWithBinding: async ({ contributionId }) => ({
      status: 'ready',
      binding: bindings[ids.indexOf(contributionId)],
    }),
    describe: async () => ({ title: 'Codex' }),
  });
  f.setSplitAuthority(pluginId, { instance });
  const cfg = join(home, 'config.toml');
  const auth = {
    'https://api.openai.com/auth': { chatgpt_user_id: 'fixture-user', chatgpt_account_id: 'fixture-workspace' },
  };
  writeFileSync(
    join(home, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { id_token: ['x', Buffer.from(JSON.stringify(auth)).toString('base64url'), 'x'].join('.') },
    }),
  );
  writeFileSync(cfg, 'model = "gpt-5.4"\n');
  const candidates = async () => (await f.request()).json().candidates;
  const official = await candidates();
  const provider = [
    'model = "gpt-5.4"',
    'model_provider = "fixture"',
    '[model_providers.fixture]',
    'name = "Fixture"',
    'base_url = "https://fixture.invalid/v1"',
    'wire_api = "responses"',
  ];
  writeFileSync(cfg, [...provider, 'requires_openai_auth = false'].join('\n'));
  const [cli, server] = await candidates();
  assert.equal(cli.readiness.status, 'configured');
  assert.equal(server?.readiness?.status, 'login_required');
  assert.equal(official[1]?.readiness?.status, 'configured');

  const key = 'QUICK_START_FIXTURE_CODEX_KEY';
  for (const requiresAuth of [[], ['requires_openai_auth = false']]) {
    delete process.env[key];
    writeFileSync(cfg, [...provider, ...requiresAuth, 'env_key = "' + key + '"'].join('\n'));
    const [withoutKey] = await candidates();
    assert.equal(withoutKey.readiness.status, 'login_required');

    process.env[key] = 'synthetic-provider-credential';
    const [withKey] = await candidates();
    assert.equal(withKey.readiness.status, 'configured');
    assert.equal(JSON.stringify(withKey).includes(process.env[key]), false);
  }
});
