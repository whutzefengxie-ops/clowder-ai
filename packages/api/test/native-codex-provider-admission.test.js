import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as admission from '../dist/config/codex-native-provider-admission.js';

const { nativeCodexProviderOwnsAuthentication } = admission;

const provider = {
  name: 'Fixture',
  base_url: 'https://provider.invalid/v1',
  wire_api: 'responses',
  requires_openai_auth: false,
};
const config = { model_provider: 'fixture', model_providers: { fixture: provider } };

test('native provider admission respects requirements before user provider selection and definition', () => {
  assert.equal(nativeCodexProviderOwnsAuthentication(config, {}), true);
  assert.equal(nativeCodexProviderOwnsAuthentication(config, { model_provider: 'openai' }), false);
  assert.equal(
    nativeCodexProviderOwnsAuthentication(config, {
      model_providers: { fixture: { ...provider, requires_openai_auth: true } },
    }),
    false,
  );
  assert.equal(
    nativeCodexProviderOwnsAuthentication(config, {
      model_providers: { fixture: { requires_openai_auth: false } },
    }),
    false,
    'a partial managed definition cannot borrow the user endpoint',
  );
  assert.equal(nativeCodexProviderOwnsAuthentication(config, { model_providers: { fixture: null } }), false);
  assert.equal(
    nativeCodexProviderOwnsAuthentication(
      { model_provider: 'openai' },
      {
        model_provider: 'fixture',
        model_providers: { fixture: provider },
      },
    ),
    true,
  );
});

test('native provider admission never bypasses a required ChatGPT identity or accepts an invalid transport', () => {
  for (const policy of [
    { forced_login_method: 'chatgpt' },
    { forced_chatgpt_workspace_id: 'fixture-workspace' },
    { allowed_login_methods: ['chatgpt'] },
    { allowed_login_methods: 'invalid' },
  ])
    assert.equal(nativeCodexProviderOwnsAuthentication(config, policy), false);
  assert.equal(nativeCodexProviderOwnsAuthentication(config, { allowed_login_methods: ['api'] }), false);
  for (const overlay of [
    { base_url: 'file:///fixture' },
    { base_url: 'https://user:secret@provider.invalid' },
    { base_url: 'invalid' },
    { wire_api: 'invalid' },
    { requires_openai_auth: 'false' },
  ])
    assert.equal(
      nativeCodexProviderOwnsAuthentication(
        {
          model_provider: 'fixture',
          model_providers: { fixture: { ...provider, ...overlay } },
        },
        {},
      ),
      false,
    );
});

test('only the effective official provider may use local OAuth for Fast', () => {
  assert.equal(process.env.CAT_CAFE_TEST_SANDBOX, '1');
  const home = mkdtempSync(join(tmpdir(), 'codex-native-fast-fixture-'));
  const claims = {
    'https://api.openai.com/auth': { chatgpt_user_id: 'fixture-user', chatgpt_account_id: 'fixture-workspace' },
  };
  const rawOAuth = JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: ['x', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'x'].join('.'),
      account_id: 'fixture-workspace',
    },
  });
  const configPath = join(home, 'config.toml');
  const authPath = join(home, 'auth.json');
  writeFileSync(configPath, 'model = "gpt-5.4"\n');
  assert.equal(admission.readNativeCodexOfficialOAuth(home, home), undefined);
  writeFileSync(authPath, rawOAuth);
  assert.deepEqual(admission.readNativeCodexOfficialOAuth(home, home), { model: 'gpt-5.4' });
  assert.equal(admission.readNativeCodexOfficialOAuth(home, home, ['--oss']), undefined);
  writeFileSync(configPath, [
    'model = "fixture-model"',
    'model_provider = "fixture"',
    '[model_providers.fixture]',
    'name = "Fixture"',
    'base_url = "https://provider.invalid/v1"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
  ].join('\n'));
  assert.equal(admission.usesNativeCodexThirdPartyProvider(home, home, []), true);
  assert.equal(admission.readNativeCodexOfficialOAuth(home, home), undefined);
  writeFileSync(configPath, 'model = "gpt-5.4"\n');
  writeFileSync(authPath, JSON.stringify({ OPENAI_API_KEY: 'fake-api-key' }));
  assert.equal(admission.readNativeCodexOfficialOAuth(home, home), undefined);
});
