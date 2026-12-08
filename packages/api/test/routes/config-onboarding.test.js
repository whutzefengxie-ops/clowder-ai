import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { resolveCatCatalogPath } from '../../dist/config/cat-catalog-store.js';
import { userPreferencesPath } from '../../dist/config/chat-background-file-generation.js';
import { configOnboardingRoutes } from '../../dist/routes/config-onboarding.js';

test('entry reports automatic eligibility for an empty catalog and fails closed', async (t) => {
  const projectRoot = mkdtempSync(join(tmpdir(), 'onboarding-admission-'));
  const app = Fastify();
  t.after(() => app.close());
  app.addHook('onRequest', async (request) => {
    request.sessionUserId = 'operator';
  });
  await app.register(configOnboardingRoutes, { projectRoot });
  const entry = () => app.inject({ url: '/api/config/onboarding/entry' });
  assert.equal((await entry()).json().autoEligible, true);

  mkdirSync(join(projectRoot, '.cat-cafe'));
  writeFileSync(
    resolveCatCatalogPath(projectRoot),
    JSON.stringify({ memberInitialization: 'user_selected_v1', breeds: [] }),
  );
  assert.equal((await entry()).json().autoEligible, true);

  writeFileSync(
    resolveCatCatalogPath(projectRoot),
    JSON.stringify({ memberInitialization: 'user_selected_v1', breeds: [{ id: 'existing' }] }),
  );
  assert.equal((await entry()).json().autoEligible, false);

  writeFileSync(resolveCatCatalogPath(projectRoot), '{');
  assert.equal((await entry()).json().autoEligible, false);

  writeFileSync(userPreferencesPath(projectRoot), '{');
  const unavailable = await entry();
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.json().code, 'preferences_unavailable');
  assert.equal(unavailable.json().autoEligible, undefined);
});
