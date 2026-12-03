import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { buildKimiLaunchArguments } from '@clowder-ai/agent-access/runtime/kimi-launch-arguments';
import { writeCatalogAccount } from '../dist/config/catalog-accounts.js';
import { writeCredential } from '../dist/config/credentials.js';
import { freezeExecutionAccountBinding } from '../dist/domains/cats/services/agents/invocation/execution-account-binding.js';
import { captureKimiMcpConfig } from '../dist/domains/cats/services/agents/providers/kimi-mcp-config.js';
import { grantAgentAdapterKimiPrint } from '../dist/domains/plugin/declared/agent-adapter-native/agent-adapter-kimi-native-grant.js';
import { invalidateCliCommand, resolveCliCommand } from '../dist/utils/cli-resolve.js';

test('Kimi API-key launch keeps the saved bare model with the real workspace MCP plan', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kimi-model-binding-'));
  const cwd = join(root, 'workspace');
  const nativeHome = join(root, 'isolated-native-home');
  const bin = join(root, 'bin');
  await Promise.all([cwd, nativeHome, bin].map((path) => mkdir(path)));
  const vars = {
    CAT_CAFE_CONFIG_ROOT: root,
    CAT_CAFE_GLOBAL_CONFIG_ROOT: root,
    CAT_CAFE_DATA_DIR: join(root, 'data'),
    PATH: bin + delimiter + process.env.PATH,
  };
  const previous = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  Object.assign(process.env, vars);
  invalidateCliCommand('kimi');
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    invalidateCliCommand('kimi');
    await rm(root, { recursive: true, force: true });
  });

  const model = 'isolated-kimi-model';
  const fallbackModel = 'fixture-owner-default/different-model';
  const catId = 'kimi-model-fixture';
  const accountRef = 'isolated-kimi-gateway';
  const callbackEnv = { CAT_CAFE_CAT_ID: catId, KIMI_CODE_HOME: nativeHome };
  await writeFile(join(nativeHome, 'config.toml'), `default_model = "${fallbackModel}"\n`);
  const script = join(bin, 'model.cjs');
  await writeFile(script, 'console.log(JSON.stringify({ fixtureModel: process.env.KIMI_MODEL_NAME }));\n');
  const shim = join(bin, process.platform === 'win32' ? 'kimi.cmd' : 'kimi');
  await writeFile(
    shim,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "%~dp0\\model.cjs"\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`,
    { mode: 0o700 },
  );
  assert.equal(await realpath(resolveCliCommand('kimi')), await realpath(shim));
  writeCatalogAccount(root, accountRef, {
    clientId: 'kimi',
    authType: 'api_key',
    baseUrl: 'http://127.0.0.1:1',
  });
  writeCredential(accountRef, { apiKey: 'synthetic-unused-key' }, root);
  const binding = freezeExecutionAccountBinding({
    catId,
    catConfig: {
      id: catId,
      clientId: 'kimi',
      carrier: 'cli',
      configurationSource: 'managed_account',
      defaultModel: model,
      agentProvider: 'plugin:official.agent-kimi/kimi',
      accountRef,
      mcpSupport: false,
    },
    workspace: { workingDirectory: cwd, usesDefaultWorkspace: false },
  });
  assert.equal(binding.executionPreferences?.model, model);
  const frozenKimiMcpConfig = await captureKimiMcpConfig({ callbackEnv, workingDirectory: cwd, mcpSupport: false });
  assert.equal(await realpath(frozenKimiMcpConfig.nativeDirectory), await realpath(nativeHome));
  assert.ok(frozenKimiMcpConfig.mcpConfig);
  const sessionId = 'model-fixture-host-session';
  const instructions = 'Synthetic Kimi role';
  const prompt = 'Synthetic model selection, no network';
  const activation = new AbortController();
  const hostSession = {
    sessionId,
    instructions,
    cwd,
    model,
    executionAccount: binding.executionAccount,
    hostOptions: {
      callbackEnv,
      frozenKimiMcpConfig,
      executionPreferences: binding.executionPreferences,
      executionAccountProjectRoot: root,
    },
  };
  const request = {
    catId,
    pluginInstanceId: 'isolated-kimi-instance',
    activationSignal: activation.signal,
    hostSession,
  };
  try {
    const { prepare } = grantAgentAdapterKimiPrint({ ...request, action: 'openSession' });
    const { agentFile } = await prepare({ hostSessionId: sessionId, instructions }, t.signal);
    const { run } = grantAgentAdapterKimiPrint({
      ...request,
      action: 'startTurn',
      hostSession: { ...hostSession, prompt },
    });
    const { args } = buildKimiLaunchArguments({ agentFile, model, prompt, imageAccessDirs: [] });
    const records = await Array.fromAsync(await run({ hostSessionId: sessionId, args }, t.signal));
    assert.deepEqual(records, [
      { kind: 'record', value: { fixtureModel: model } },
      { kind: 'exit', code: 0 },
    ]);
  } finally {
    grantAgentAdapterKimiPrint({ ...request, action: 'release' });
    activation.abort();
  }
});
