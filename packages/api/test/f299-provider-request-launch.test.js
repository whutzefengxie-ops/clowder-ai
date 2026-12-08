import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { readNativeCodexProviderEnvironment } from '../dist/config/codex-native-provider-admission.js';
import { createRequestGenerationRecorder } from '../dist/domains/cats/services/agents/invocation/request-generation-recorder.js';
import { grantAgentAdapterCodexExec } from '../dist/domains/plugin/declared/agent-adapter-native/codex/agent-adapter-codex-native-grant.js';
import { invalidateCliCommand, resolveCliCommand } from '../dist/utils/cli-resolve.js';

test('F299 official Codex CLI awaits the durable request before starting the native process', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'codex-f299-grant-'));
  const oldPath = process.env.PATH;
  t.after(async () => {
    if (oldPath == null) delete process.env.PATH;
    else process.env.PATH = oldPath;
    await rm(cwd, { recursive: true, force: true });
  });
  const command = process.platform === 'win32' ? 'codex.cmd' : 'codex';
  await writeFile(join(cwd, command), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  process.env.PATH = cwd + delimiter + (oldPath ?? '');

  let prepared;
  let generation;
  const deliveries = [];
  const recorder = createRequestGenerationRecorder({
    invocationId: 'codex-opening-invocation',
    threadId: 'codex-opening-thread',
    userId: 'codex-opening-owner',
    catId: 'codex-astra',
    transcriptWriter: {
      keyedContentDigest: async () => `hmac-sha256:${'a'.repeat(64)}`,
      appendDurableEvent: async () => {},
    },
    sessionChainStore: {
      getActive: async () => ({
        id: 'codex-opening-session',
        threadId: 'codex-opening-thread',
        catId: 'codex-astra',
        seq: 0,
      }),
    },
    profileRepository: {
      readCapsule: () => ({ content: '先讲结果。', revision: 'sha256:opening-fixture' }),
    },
    onProfileOpeningObserved: async (delivery) => deliveries.push(delivery),
    snapshot: () => ({
      continuity: { mode: 'cold', contextEpoch: 1, transition: 'fresh', capability: 'exact', compactionRefs: [] },
      messageSourceRefs: [],
      nativeInstructionSourceRefs: [],
      presentations: [],
    }),
  });
  const instructions = 'CODEX-L0\n## 主人画像\n\n先讲结果。';
  const activationSignal = new AbortController().signal;
  const request = {
    catId: 'codex-astra',
    activationSignal,
    hostSession: {
      sessionId: 'codex-opening-session',
      cwd,
      model: 'gpt-test',
      instructions,
      prompt: 'codex-message',
      hostOptions: {
        executionPreferences: { clientId: 'openai', carrier: 'cli' },
        toolExecutionPolicy: { mode: 'read_only' },
        async beforeProviderLaunch(options) {
          prepared = options;
          generation = await recorder.recordPrepared(prepared, { attempt: 1 });
          throw new Error('fixture durable launch veto');
        },
      },
    },
  };
  const opened = grantAgentAdapterCodexExec({ ...request, action: 'openSession' });
  assert.deepEqual(
    await opened.prepare({ hostSessionId: request.hostSession.sessionId, instructions }, activationSignal),
    { allowTools: true },
  );
  const started = grantAgentAdapterCodexExec({ ...request, action: 'startTurn' });
  const input = {
    hostSessionId: request.hostSession.sessionId,
    stdin: request.hostSession.prompt,
    args: [
      'exec',
      '--json',
      '-c',
      `developer_instructions=${JSON.stringify(instructions)}`,
      '--model',
      'gpt-test',
      '--',
      '-',
    ],
  };
  for (const args of [
    input.args.map((arg) => (arg.startsWith('developer_instructions=') ? 'developer_instructions="override"' : arg)),
    [...input.args.slice(0, -1), input.stdin],
  ]) {
    await assert.rejects(started.run({ ...input, args }, activationSignal), /outside the Host grant/);
    assert.equal(prepared, undefined);
  }
  await assert.rejects(started.run(input, activationSignal), /fixture durable launch veto/);

  assert.equal(prepared.message.body, request.hostSession.prompt);
  assert.deepEqual(prepared.nativeInstructions, [{ body: instructions, injectionDecision: 'native_l0_compiled' }]);
  assert.equal(prepared.runtime.carrier, 'exec_json');
  assert.equal(prepared.runtime.toolExecutionPolicy, 'read_only');
  assert.deepEqual(prepared.tools.declaredServerNames, []);
  assert.equal(deliveries.length, 0, 'preparation is not observed delivery');
  await recorder.recordObserved(generation, { evidenceRef: 'native-thread' });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].sourceRevision, 'sha256:opening-fixture');
  assert.equal(deliveries[0].consumerCatId, 'codex-astra');
});

test('native Codex launch applies Fast to the inherited official OAuth model and drops it for a custom provider', async (t) => {
  assert.equal(process.env.CAT_CAFE_TEST_SANDBOX, '1');
  const cwd = await mkdtemp(join(tmpdir(), 'codex-fast-'));
  const previous = process.env;
  process.env = {
    ...previous,
    CODEX_HOME: cwd,
    PATH: cwd + delimiter + (previous.PATH ?? ''),
    FIXTURE_CODEX_GATEWAY_TOKEN: 'synthetic-gateway-token',
    CAT_CAFE_FIXTURE_CALLBACK_TOKEN: 'synthetic-host-token',
  };
  t.after(async () => {
    process.env = previous;
    invalidateCliCommand('codex');
    await rm(cwd, { recursive: true, force: true });
  });
  const command = join(cwd, process.platform === 'win32' ? 'codex.cmd' : 'codex');
  await writeFile(command, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  invalidateCliCommand('codex');
  assert.equal(resolveCliCommand('codex')?.toLowerCase(), command.toLowerCase());
  const claims = {
    'https://api.openai.com/auth': { chatgpt_user_id: 'fixture-user', chatgpt_account_id: 'fixture-workspace' },
  };
  await writeFile(
    join(cwd, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { id_token: ['x', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'x'].join('.') },
    }),
  );
  const configPath = join(cwd, 'config.toml');
  const launchReceipt = async () => {
    const signal = new AbortController().signal;
    const sessionId = 'native-fast-fixture';
    const instructions = 'Fixture instructions';
    const prompt = 'Fixture turn';
    let runtime;
    const request = {
      catId: 'fixture',
      activationSignal: signal,
      hostSession: {
        sessionId,
        cwd,
        instructions,
        prompt,
        hostOptions: {
          requestedServiceTier: 'fast',
          executionPreferences: {
            clientId: 'openai',
            carrier: 'cli',
            model: '',
            effort: '',
            nativeAuthentication: true,
            configurationSource: 'native_tool',
          },
          async beforeProviderLaunch(receipt) {
            runtime = receipt.runtime;
            throw new Error('fixture pre-launch stop');
          },
        },
      },
    };
    const opened = grantAgentAdapterCodexExec({ ...request, action: 'openSession' });
    await opened.prepare({ hostSessionId: sessionId, instructions }, signal);
    const started = grantAgentAdapterCodexExec({ ...request, action: 'startTurn' });
    const args = ['exec', '--json', '-c', 'developer_instructions=' + JSON.stringify(instructions), '--', '-'];
    await assert.rejects(
      started.run({ hostSessionId: sessionId, args, stdin: prompt }, signal),
      /fixture pre-launch stop/,
    );
    assert.equal(runtime.model, undefined);
    assert.equal(runtime.reasoningEffort, undefined);
    return runtime.serviceTier;
  };
  await writeFile(configPath, 'model = "gpt-5.4"\n');
  assert.equal(await launchReceipt(), 'fast');
  const custom = [
    'model = "gpt-5.4"',
    'model_provider = "fixture"',
    '[model_providers.fixture]',
    'name = "Fixture"',
    'base_url = "https://provider.invalid/v1"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
  ].join('\n');
  await writeFile(configPath, custom + '\nenv_key = "FIXTURE_CODEX_GATEWAY_TOKEN"\n');
  assert.equal(await launchReceipt(), undefined);
  assert.deepEqual(readNativeCodexProviderEnvironment(cwd, cwd, []), {
    FIXTURE_CODEX_GATEWAY_TOKEN: 'synthetic-gateway-token',
  });
  for (const key of ['CAT_CAFE_FIXTURE_CALLBACK_TOKEN', 'HOME', 'PATH']) {
    await writeFile(configPath, custom + '\nenv_key = ' + JSON.stringify(key) + '\n');
    assert.deepEqual(readNativeCodexProviderEnvironment(cwd, cwd, []), {});
  }
});
