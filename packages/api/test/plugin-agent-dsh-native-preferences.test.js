import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentAdapterAcpRuntime } from '../dist/domains/plugin/declared/agent-adapter-native/agent-adapter-acp-runtime.js';

const original = 'persisted-native';
const cwd = process.cwd();
const raw = (value) => [
  { id: 'model', category: 'model', currentValue: value, options: [{ value: 'base' }, { value: 'selected' }] },
  {
    id: 'reasoning_effort',
    category: 'thought_level',
    currentValue: 'high',
    options: [{ value: 'low' }, { value: 'high' }],
  },
];

test('DSH native configuration port recovers the exact dirty session before reading and setting', async (t) => {
  const activation = new AbortController();
  t.after(() => activation.abort());
  const signals = new AbortController();
  const observed = [];
  let connections = 0;
  const runtime = createAgentAdapterAcpRuntime(async () => {
    const connection = ++connections;
    return {
      cwd,
      configurationScope: 'verified-profile-scope',
      client: {
        isSafeForSingleFlightReuse: connection !== 1,
        async resumeSession(id) {
          observed.push(['resume', connection, id]);
          return { sessionId: id, configOptions: raw(connection === 1 ? 'base' : 'selected') };
        },
        async newSession() {
          assert.fail('existing dirty session cannot launch another native ID');
        },
        async setSessionConfigOption(id, key, value) {
          observed.push(['set', connection, id, key, value]);
          return { configOptions: raw(value) };
        },
        async closeSession(id) {
          observed.push(['closeSession', connection, id]);
        },
        async close() {
          observed.push(['close', connection]);
        },
      },
    };
  }, activation.signal);
  assert.deepEqual(
    await runtime.open({ hostSessionId: 'host', resumeNativeSessionId: original }, signals.signal, true),
    { ok: true, nativeSessionId: original },
  );
  const readback = await runtime.readConfiguration('host', signals.signal);
  assert.match(readback.preferenceScope, /^[a-f0-9]{64}$/);
  assert.deepEqual(readback.configOptions, raw('selected'));
  assert.equal(readback.nativeSessionId, original);
  await assert.rejects(
    runtime.setConfiguration({ hostSessionId: 'host', configId: 'model', value: 'not-advertised' }, signals.signal),
    /not-advertised/,
  );
  const configured = await runtime.setConfiguration(
    { hostSessionId: 'host', configId: 'model', value: 'base' },
    signals.signal,
  );
  assert.deepEqual(configured, {
    nativeSessionId: original,
    preferenceScope: readback.preferenceScope,
    configOptions: raw('base'),
  });
  assert.deepEqual(observed, [
    ['resume', 1, original],
    ['closeSession', 1, original],
    ['close', 1],
    ['resume', 2, original],
    ['set', 2, original, 'model', 'base'],
  ]);
});
