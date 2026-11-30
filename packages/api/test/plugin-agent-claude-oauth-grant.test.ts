import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import { writeCatalogAccount } from '../src/config/catalog-accounts.js';
import { writeCredential } from '../src/config/credentials.js';
import { getResolvedCats } from '../src/config/resolved-cats.js';
import { freezeExecutionAccountBinding } from '../src/domains/cats/services/agents/invocation/execution-account-binding.js';
import { grantAgentAdapterNativeRuntime } from '../src/domains/plugin/declared/agent-adapter-native/agent-adapter-native-grant.js';
import { catsRoutes } from '../src/routes/cats.js';
import { resolveCliCommand } from '../src/utils/cli-resolve.js';

test('an official Claude member uses only its selected managed subscription in the native child', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'claude-managed-grant-'));
  const previous = { ...process.env };
  const activation = new AbortController();
  t.after(async () => {
    activation.abort();
    process.env = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });
  const template = join(root, 'cat-template.json');
  await writeFile(template, JSON.stringify({ version: 1, breeds: [], roleTemplates: [] }));
  const accountRef = 'fixture-managed';
  const token = 'sk-ant-oat01-local_fixture_only';
  Object.assign(process.env, {
    CAT_TEMPLATE_PATH: template,
    CAT_CAFE_CONFIG_ROOT: root,
    CAT_CAFE_GLOBAL_CONFIG_ROOT: root,
    CAT_CAFE_DATA_DIR: join(root, 'data'),
    ANTHROPIC_API_KEY: 'ambient-fixture-key',
    ANTHROPIC_BASE_URL: 'https://invalid.example',
    CLAUDE_CODE_OAUTH_TOKEN: 'ambient-fixture-token',
    PATH: root + delimiter + previous.PATH,
  });
  writeCatalogAccount(root, accountRef, {
    clientId: 'anthropic',
    authType: 'oauth',
    claude: { kind: 'long_lived_token' },
  });
  writeCredential(accountRef, { accessToken: token }, root);
  const catId = 'qa-claude';
  const app = Fastify();
  t.after(() => app.close());
  await app.register(catsRoutes);
  const created = await app.inject({
    method: 'POST',
    url: '/api/cats',
    headers: { 'x-cat-cafe-user': 'default-user' },
    payload: {
      catId,
      name: 'Claude QA',
      displayName: 'Claude QA',
      avatar: '/fixture.png',
      color: { primary: '#123456', secondary: '#abcdef' },
      mentionPatterns: ['@qa-claude'],
      roleDescription: 'QA role',
      personality: '',
      clientId: 'acp',
      carrier: 'acp',
      configurationSource: 'native_tool',
      accountRef,
      agentProvider: 'plugin:official.agent-claude-code/claude-code',
      defaultModel: 'claude-sonnet-4-6',
      mcpSupport: false,
      acp: { command: 'plugin-agent', startupArgs: [], transport: 'stdio' },
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().cat.accountRef, accountRef);
  assert.ok(!created.body.includes(token));
  const catConfig = getResolvedCats(root)[catId];
  assert.ok(catConfig);
  const selection = { catId, catConfig, workspace: { workingDirectory: root, usesDefaultWorkspace: false } };
  const binding = freezeExecutionAccountBinding(selection);
  assert.equal(binding.executionAccount?.accountRef, accountRef);
  assert.equal(binding.executionAccount.authType, 'oauth');
  assert.ok(binding.executionAccount.credentialVersion);
  assert.ok(!JSON.stringify(binding.executionAccount).includes(token));
  assert.equal(binding.accountEnv?.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.throws(
    () =>
      freezeExecutionAccountBinding({
        ...selection,
        catConfig: { ...catConfig, agentProvider: 'plugin:fixture.other/claude-code' },
      }),
    /Claude token accounts/,
  );

  const hostSession = {
    sessionId: 'qa-host',
    cwd: root,
    instructions: 'QA role',
    executionAccount: binding.executionAccount,
    hostOptions: { executionAccountProjectRoot: root },
  };
  const request = {
    pluginId: 'official.agent-claude-code',
    contributionId: 'claude-code',
    packageDigest: 'fixture',
    pluginInstanceId: 'qa-instance',
    packageProvenance: {
      kind: 'catalog' as const,
      catalogId: 'official.agent-claude-code',
      packageName: '@clowder-ai/agent-claude-code',
    },
    catId,
    activationSignal: activation.signal,
    action: 'openSession' as const,
    hostSession,
  };
  const grant = grantAgentAdapterNativeRuntime(request);
  assert.ok(grant?.prepare);
  const input = { hostSessionId: hostSession.sessionId, instructions: hostSession.instructions };
  const prepared = await grant.prepare(input, t.signal);
  assert.ok(prepared.agentFile);
  assert.equal(await readFile(prepared.agentFile, 'utf8'), input.instructions);
  assert.ok(!JSON.stringify(prepared).includes(token));
  assert.equal(
    grantAgentAdapterNativeRuntime({
      ...request,
      hostSession: {
        ...hostSession,
        hostOptions: { ...hostSession.hostOptions, requiredTools: ['Bash'] },
      },
    }),
    undefined,
  );

  const windows = process.platform === 'win32';
  const cli = join(root, windows ? 'claude.cmd' : 'claude');
  const probe = fileURLToPath(new URL('./fixtures/claude-managed-oauth-probe.cjs', import.meta.url));
  await writeFile(
    cli,
    windows
      ? `@echo off\r\n"${process.execPath}" "${probe}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${probe}" "$@"\n`,
    { mode: 0o700 },
  );
  assert.equal(await realpath(resolveCliCommand('claude') ?? ''), await realpath(cli));
  const start = grantAgentAdapterNativeRuntime({
    ...request,
    action: 'startTurn',
    hostSession: { ...hostSession, prompt: 'QA' },
  });
  assert.ok(start?.run);
  const args = [
    '--print',
    '--verbose',
    '--output-format',
    'stream-json',
    '--system-prompt-file',
    prepared.agentFile,
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    '',
  ];
  const events = await Array.fromAsync(
    await start.run({ hostSessionId: input.hostSessionId, args, stdin: 'QA' }, t.signal),
  );
  assert.ok(!JSON.stringify(events).includes(token));
  const result = events[0];
  assert.equal(result?.kind, 'record', JSON.stringify(events));
  const record = result.value as {
    correctAccount: boolean;
    gateway: string | null;
    noTools: boolean;
    privateEvent: string;
    id: string;
  };
  assert.equal(record.correctAccount, true);
  assert.equal(record.gateway, null);
  assert.equal(record.noTools, true);
  assert.equal(record.privateEvent, '[TOKEN_REDACTED]');
  assert.match(record.id, /^[0-9a-f-]{36}$/);
  const resumed = grantAgentAdapterNativeRuntime({
    ...request,
    hostSession: { ...hostSession, resumeNativeSessionId: record.id },
  });
  const reopened = await resumed?.prepare?.({ ...input, resumeNativeSessionId: record.id }, t.signal);
  assert.equal(reopened?.nativeSessionId, record.id);
  const resumedFile = reopened.agentFile;
  assert.ok(resumedFile);
  const resumeArgs = [...args.map((arg) => (arg === prepared.agentFile ? resumedFile : arg)), '--resume', record.id];
  const runResumed = async (prompt: string, signal: AbortSignal) => {
    const turn = grantAgentAdapterNativeRuntime({
      ...request,
      action: 'startTurn',
      hostSession: { ...hostSession, nativeSessionId: record.id, prompt },
    });
    assert.ok(turn?.run);
    return turn.run({ hostSessionId: input.hostSessionId, args: resumeArgs, stdin: prompt }, signal);
  };
  const cancellation = new AbortController();
  const waiting = (await runResumed('wait for cancellation', cancellation.signal))[Symbol.asyncIterator]();
  assert.equal((await waiting.next()).value?.kind, 'record');
  cancellation.abort();
  const stopped = await waiting.next();
  assert.ok(stopped.done || stopped.value.kind === 'exit');
  await waiting.return?.();
  const recovered = await Array.fromAsync(await runResumed('continue', t.signal));
  assert.equal(recovered[0]?.kind, 'record');
  assert.equal((recovered[0].value as { id: string }).id, record.id);
  writeCredential(accountRef, { accessToken: 'sk-ant-oat01-rotated_fixture_only' }, root);
  await assert.rejects(grant.prepare(input, t.signal), /account.*changed/);
});
