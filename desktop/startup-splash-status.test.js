const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createStartupSplashStatus } = require('./startup-splash-status');

const runtime = { redisPort: 19399, apiPort: 19304, frontendPort: 19303 };

test('projects instance ports and keeps the real failed step during cancellation and fallback replay', () => {
  const sent = [];
  let window;
  const status = createStartupSplashStatus(() => window, runtime);
  assert.deepEqual(status.getStatus().services.map(({ name, port }) => [name, port]), [
    ['Redis', 19399], ['Web', 19303], ['API', 19304],
  ]);
  status.onStartupService('Redis', 'ready');
  status.sendSplashStatus('services', 'notice');
  status.onStartupService('API', 'failed', '端口归属校验未通过');
  status.onStartupService('Web', 'cancelled');
  status.sendSplashStatus('failed');
  window = { isDestroyed: () => false, webContents: {
    isDestroyed: () => false,
    send: (channel, snapshot) => sent.push([channel, snapshot]),
  } };
  status.sendSplashStatus();
  assert.equal(sent[0][0], 'splash-status');
  assert.equal(sent[0][1].stage, 'failed');
  assert.equal(sent[0][1].notice, 'notice');
  assert.equal(sent[0][1].failureStep, 'API · 端口 19304 · 端口归属校验未通过');
  assert.deepEqual(sent[0][1].services.map(({ state }) => state), ['ready', 'cancelled', 'failed']);
});

test('preflight failure identifies its phase and leaves all service states waiting', () => {
  const status = createStartupSplashStatus(() => null, runtime);
  status.sendSplashStatus('failed');
  assert.equal(status.getStatus().failureStep, '启动前检查');
  assert.ok(status.getStatus().services.every(({ state }) => state === 'waiting'));
});
