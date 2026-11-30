import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { writeCatalogAccount } from '../src/config/catalog-accounts.js';
import { getResolvedCats } from '../src/config/resolved-cats.js';
import { createRuntimeCat } from '../src/config/runtime-cat-catalog.js';
import { freezeExecutionAccountBinding } from '../src/domains/cats/services/agents/invocation/execution-account-binding.js';
import { grantAgentAdapterNativeRuntime } from '../src/domains/plugin/declared/agent-adapter-native/agent-adapter-native-grant.js';

test('saved Codex adapter freezes its selected native OAuth account and admits only that account', async (t) => {
  const parent = resolve(tmpdir());
  const root = await mkdtemp(join(parent, 'codex-oauth-grant-'));
  const env = { ...process.env };
  t.after(async () => {
    process.env = env;
    assert.equal(dirname(root), parent);
    await rm(root, { recursive: true, force: true });
  });
  const home = join(root, 'native-codex');
  const workspace = join(root, 'workspace');
  await Promise.all([mkdir(home), mkdir(workspace)]);
  const template = join(root, 'cat-template.json');
  await writeFile(template, JSON.stringify({ version: 1, breeds: [], roleTemplates: [] }));
  Object.assign(process.env, {
    CAT_TEMPLATE_PATH: template,
    CAT_CAFE_CONFIG_ROOT: root,
    CAT_CAFE_GLOBAL_CONFIG_ROOT: root,
    CAT_CAFE_DATA_DIR: join(root, 'data'),
    CODEX_HOME: home,
    CODEX_SQLITE_HOME: home,
  });
  const claims = {
    'https://api.openai.com/auth': { chatgpt_user_id: 'fixture-user', chatgpt_account_id: 'fixture-workspace' },
  };
  const idToken = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
  await writeFile(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: idToken } }));
  writeCatalogAccount(root, 'fixture-oauth', { clientId: 'openai', authType: 'oauth' });
  const catId = 'fixture-codex';
  createRuntimeCat(root, {
    catId,
    name: 'Codex fixture',
    displayName: 'Codex fixture',
    avatar: '/fixture.png',
    color: { primary: '#123456', secondary: '#abcdef' },
    mentionPatterns: ['@fixture-codex'],
    roleDescription: 'fixture role',
    personality: '',
    clientId: 'acp',
    carrier: 'acp',
    configurationSource: 'native_tool',
    agentProvider: 'plugin:official.agent-codex/codex',
    accountRef: 'fixture-oauth',
    defaultModel: 'fixture-model',
    mcpSupport: false,
    acp: { command: 'plugin-agent', startupArgs: [], transport: 'stdio' },
  });
  const catConfig = getResolvedCats(root)[catId];
  assert.equal(catConfig?.agentProvider, 'plugin:official.agent-codex/codex');
  const binding = freezeExecutionAccountBinding({
    catId,
    catConfig,
    workspace: { workingDirectory: workspace, usesDefaultWorkspace: false },
  });
  assert.equal(binding.codexAccountLaunch?.authMode, 'oauth');
  assert.equal(binding.executionAccount?.accountRef, 'fixture-oauth');

  const request = {
    pluginId: 'official.agent-codex',
    contributionId: 'codex',
    pluginInstanceId: 'pi_codex_oauth',
    packageProvenance: { kind: 'catalog' as const, catalogId: 'official.agent-codex', packageName: '@clowder-ai/agent-codex' },
    packageDigest: 'reviewed-fixture',
    catId,
    action: 'openSession' as const,
    activationSignal: t.signal,
    hostSession: {
      sessionId: 'oauth-fixture',
      cwd: workspace,
      instructions: 'fixture role',
      executionAccount: binding.executionAccount,
      hostOptions: {
        codexAccountLaunch: binding.codexAccountLaunch,
        codexLaunchPolicy: binding.codexLaunchPolicy,
        executionAccountProjectRoot: binding.projectRoot,
      },
    },
  };
  const grant = grantAgentAdapterNativeRuntime(request);
  assert.ok(grant?.prepare);
  const input = { hostSessionId: 'oauth-fixture', instructions: 'fixture role' };
  assert.deepEqual(await grant.prepare(input, t.signal), {});
  assert.equal(grantAgentAdapterNativeRuntime({ ...request, contributionId: 'wrong' }), undefined);
  assert.equal(
    grantAgentAdapterNativeRuntime({
      ...request,
      hostSession: { ...request.hostSession, executionAccount: undefined },
    }),
    undefined,
  );
  assert.deepEqual(
    await grantAgentAdapterNativeRuntime({
      ...request,
      hostSession: { ...request.hostSession, resumeNativeSessionId: '796de581-37a4-48ad-99d9-720307fdedec' },
    })?.prepare?.({ ...input, resumeNativeSessionId: '796de581-37a4-48ad-99d9-720307fdedec' }, t.signal),
    {},
  );
  await writeFile(join(home, 'auth.json'), '{"OPENAI_API_KEY":"fixture"}');
  await assert.rejects(grant.prepare(input, t.signal), /codex_oauth_login_unavailable/);
});

test('Codex workspace tool reads one text file and rejects off-workspace files', async (t) => {
  const parent = resolve(tmpdir());
  const root = await mkdtemp(join(parent, 'codex-workspace-tool-'));
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside');
  const marker = randomUUID();
  const client = new Client({ name: 'workspace-tool-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    assert.equal(dirname(root), parent);
    await rm(root, { recursive: true, force: true });
  });
  await Promise.all([mkdir(workspace), mkdir(outside)]);
  await Promise.all([
    writeFile(join(workspace, 'marker.txt'), marker),
    writeFile(join(outside, 'private.txt'), 'out-of-bounds fixture'),
    symlink(outside, join(workspace, 'outside-link'), 'junction'),
  ]);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        'tsx',
        fileURLToPath(
          new URL(
            '../src/domains/plugin/declared/agent-adapter-native/codex-workspace-read-server.ts',
            import.meta.url,
          ),
        ),
        await realpath(workspace),
      ],
    }),
  );
  const list = await client.listTools();
  assert.deepEqual(
    list.tools.map(({ name }) => name),
    ['read_workspace_file'],
  );
  const read = (path: string) => client.callTool({ name: 'read_workspace_file', arguments: { path } });
  assert.deepEqual((await read('marker.txt')).content, [{ type: 'text', text: marker }]);
  for (const path of ['../outside/private.txt', join(outside, 'private.txt'), 'outside-link/private.txt']) {
    const result = await read(path);
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result.content), /out-of-bounds fixture/);
  }
});
