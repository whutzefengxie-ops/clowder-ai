import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { writeCatalogAccount } from '../dist/config/catalog-accounts.js';
import { resolveKimiQuotaExecutionOwner } from '../dist/config/kimi-quota-identity.js';
import { grantAgentAdapterNativeRuntime } from '../dist/domains/plugin/declared/agent-adapter-native/agent-adapter-native-grant.js';

test('default detection grants only inspect for a matching catalog identity', () => {
  const source = {
    kind: 'catalog',
    catalogId: 'official.agent-kimi',
    packageName: '@clowder-ai/agent-kimi',
  };
  const request = {
    pluginId: 'official.agent-kimi',
    contributionId: 'kimi',
    pluginInstanceId: 'pi_kimi',
    packageDigest: 'verified-host-inventory-digest',
    packageProvenance: source,
    action: 'detect',
  };
  assert.deepEqual(Object.keys(grantAgentAdapterNativeRuntime(request) ?? {}), ['inspect']);
  for (const mismatch of [
    { pluginId: 'local.agent-kimi' },
    { contributionId: 'codex' },
    { packageProvenance: { ...source, catalogId: 'agent-kimi' } },
    { packageProvenance: { ...source, catalogId: 'other' } },
    { packageProvenance: { ...source, packageName: '@other/agent-kimi' } },
    { packageProvenance: { kind: 'local-archive', packageName: source.packageName } },
    { packageProvenance: { kind: 'git', url: 'https://example.invalid/agent', packageName: source.packageName } },
    { packageProvenance: undefined },
    { action: 'quota' },
    { action: 'openSession' },
  ]) {
    assert.equal(grantAgentAdapterNativeRuntime({ ...request, ...mismatch }), undefined);
  }
});

test('trusted DSH detection grants only read-only inspection before a member exists', () => {
  const request = {
    pluginId: 'official.agent-dsh',
    contributionId: 'dsh',
    pluginInstanceId: 'pi_dsh',
    packageDigest: 'verified-host-inventory-digest',
    packageProvenance: { kind: 'catalog', catalogId: 'official.agent-dsh', packageName: '@clowder-ai/agent-dsh' },
    activationSignal: new AbortController().signal,
    action: 'detect',
  };
  assert.deepEqual(Object.keys(grantAgentAdapterNativeRuntime(request) ?? {}), ['inspect']);
  assert.equal(grantAgentAdapterNativeRuntime({ ...request, action: 'openSession' }), undefined);
  assert.equal(
    grantAgentAdapterNativeRuntime({
      ...request,
      packageProvenance: { ...request.packageProvenance, catalogId: 'agent-dsh' },
    }),
    undefined,
  );
  assert.equal(grantAgentAdapterNativeRuntime({ ...request, packageProvenance: { kind: 'local-archive' } }), undefined);
});

test('only the reviewed DSH local archive can obtain the native inspection grant', () => {
  const request = {
    pluginId: 'official.agent-dsh',
    contributionId: 'dsh',
    pluginInstanceId: 'pi_dsh_local',
    packageDigest: 'sha512-RCizrilKZxGxU4nQX4SvhlJ4//7wphwHZ0QZznYRs7Zbhzhr6ua6Qf6UMnf7EING6d6/xn8SPiS6v/RHn94bGQ==',
    packageProvenance: { kind: 'local-archive', packageName: '@clowder-ai/agent-dsh' },
    activationSignal: new AbortController().signal,
    action: 'detect',
  };
  assert.deepEqual(Object.keys(grantAgentAdapterNativeRuntime(request) ?? {}), ['inspect']);
  for (const mismatch of [
    { packageDigest: 'sha512-other' },
    { pluginId: 'other.agent-dsh' },
    { contributionId: 'other' },
    { packageProvenance: { ...request.packageProvenance, packageName: '@other/agent-dsh' } },
    { packageProvenance: { ...request.packageProvenance, kind: 'local-directory' } },
    { action: 'openSession' },
    { action: 'startTurn' },
  ]) {
    assert.equal(grantAgentAdapterNativeRuntime({ ...request, ...mismatch }), undefined);
  }
});

test('the reviewed Codex local archive can detect without gaining account or process authority', () => {
  const request = {
    pluginId: 'official.agent-codex',
    contributionId: 'codex',
    pluginInstanceId: 'pi_codex_local',
    packageDigest: 'sha512-PELJjju5nFEhNNWzHwWR7CFnSz8/CU0BJUkomNMf6n8uf7ENUnOXRwMR/JU4NUcuKQEXKRtR8XJBZhseiyhoSA==',
    packageProvenance: { kind: 'local-archive', packageName: '@clowder-ai/agent-codex' },
    activationSignal: new AbortController().signal,
    action: 'detect',
  };
  assert.deepEqual(Object.keys(grantAgentAdapterNativeRuntime(request) ?? {}), ['inspect']);
  for (const mismatch of [
    { packageDigest: 'sha512-other' },
    { contributionId: 'other' },
    { packageProvenance: { kind: 'local-directory', packageName: request.packageProvenance.packageName } },
    { packageProvenance: { kind: 'local-archive', packageName: '@other/agent-codex' } },
    { action: 'openSession' },
    { action: 'startTurn' },
  ]) {
    assert.equal(grantAgentAdapterNativeRuntime({ ...request, ...mismatch }), undefined);
  }
});

test('the reviewed Claude Code local archive can detect without gaining account or process authority', () => {
  const request = {
    pluginId: 'official.agent-claude-code',
    contributionId: 'claude-code',
    pluginInstanceId: 'pi_claude_code_local',
    packageDigest: 'sha512-wAnbBIcOb73/KLMGObk5ltJb8pVyIeeDA7z0147e87r7oJD/odCcg6hfSVjYOeztB8/8GMtCxtSGTrLbJcGiEQ==',
    packageProvenance: { kind: 'local-archive', packageName: '@clowder-ai/agent-claude-code' },
    activationSignal: new AbortController().signal,
    action: 'detect',
  };
  assert.deepEqual(Object.keys(grantAgentAdapterNativeRuntime(request) ?? {}), ['inspect']);
  for (const mismatch of [
    { packageDigest: 'sha512-other' },
    { contributionId: 'other' },
    { packageProvenance: { kind: 'local-directory', packageName: request.packageProvenance.packageName } },
    { packageProvenance: { kind: 'local-archive', packageName: '@other/agent-claude-code' } },
    { action: 'openSession' },
    { action: 'startTurn' },
  ]) {
    assert.equal(grantAgentAdapterNativeRuntime({ ...request, ...mismatch }), undefined);
  }
});

const reviewedClientArchives = [
  {
    pluginId: 'official.agent-dsh',
    contributionId: 'dsh',
    packageName: '@clowder-ai/agent-dsh',
    digest: 'sha512-+Lr0Ims0+r4qLWmoNlrYx1/OFXKypj7NqTexOqgXfdX8TJfQSj9vXWNOWZK/UR0v/n8mJ91/kwRlibgjb/k4cg==',
  },
  {
    pluginId: 'official.agent-claude-code',
    contributionId: 'claude-code',
    packageName: '@clowder-ai/agent-claude-code',
    digest: 'sha512-uD2JX/MlKolXQ2EhcuF7Ul05zfXNgju57a5po6EKWGDxYSEHpI/Y5jpFvlv9AKIx6CDTnxQbqiGVXou6vrmRYQ==',
  },
  {
    pluginId: 'official.agent-codex',
    contributionId: 'codex',
    packageName: '@clowder-ai/agent-codex',
    digest: 'sha512-TdIsSWJNo/Z7VIn5nTe//IOfBYF5NVl6XCPBK07dy53ibgo2YMjZU4yOAG3Iip45ASRag0S69rkbH9HgH2q4DA==',
  },
  {
    pluginId: 'official.agent-kimi',
    contributionId: 'kimi',
    packageName: '@clowder-ai/agent-kimi',
    digest: 'sha512-BGvOPCPp/ecLP5CyWF8iIarXWk9XTigi+2Ox4m17z2VX5STuQ/x4w7+X1/rRB4lHRoqcArjeIe0LN+M4hmaywg==',
  },
  {
    pluginId: 'official.agent-agy',
    contributionId: 'agy',
    packageName: '@clowder-ai/agent-agy',
    digest: 'sha512-xP2z513dMsWAhdfGj9dRvcJqEk3adcJpASu0VYnBKKI4goujtSOJwZyRLDaSPKVEoiQ2CO+l3Frv47QPaPKpmQ==',
  },
  {
    pluginId: 'official.agent-kimi',
    contributionId: 'kimi',
    packageName: '@clowder-ai/agent-kimi',
    digest: 'sha512-CrAXkXE/aGzFsPKwKeiFtAXU5otQytJfbzTXveMBMrmceuhUHmpNQNbfnPGscgAINdsTlicroCBtSJSfrqm6Ug==',
  },
  {
    pluginId: 'official.agent-agy',
    contributionId: 'agy',
    packageName: '@clowder-ai/agent-agy',
    digest: 'sha512-MsliivGPT8QcJmKhpekAT1nNksOC9Ndgx1C1kkvzWjeIL6mKXN3g6ZVA5XtxWr6O3BjRhQXg7hmt+8gv7FgLXA==',
  },
  {
    pluginId: 'official.agent-agy',
    contributionId: 'agy',
    packageName: '@clowder-ai/agent-agy',
    digest: 'sha512-MxS+2ASOVDBpjeqeX5hvZ68YiXsi1a/s6CghKRBV1d2K7y1/xSeUn/WEZvG8RkgUjItBKorndGVJ67Ju5lntyA==',
  },
];

for (const reviewed of reviewedClientArchives) {
  test(`the reviewed ${reviewed.pluginId} local archive (${reviewed.digest.slice(7, 15)}) can detect only through its exact identity`, () => {
    const request = {
      pluginId: reviewed.pluginId,
      contributionId: reviewed.contributionId,
      pluginInstanceId: 'pi_' + reviewed.contributionId + '_local',
      packageDigest: reviewed.digest,
      packageProvenance: { kind: 'local-archive', packageName: reviewed.packageName },
      activationSignal: new AbortController().signal,
      action: 'detect',
    };
    assert.deepEqual(Object.keys(grantAgentAdapterNativeRuntime(request) ?? {}), ['inspect']);
    for (const mismatch of [
      { packageDigest: 'sha512-other' },
      ...reviewedClientArchives.filter((archive) => archive.pluginId !== reviewed.pluginId).map((archive) => ({
        packageDigest: archive.digest,
      })),
      { pluginId: 'other.agent' },
      { contributionId: 'other' },
      { packageProvenance: { kind: 'local-directory', packageName: reviewed.packageName } },
      { packageProvenance: { kind: 'git', url: 'https://example.invalid/custom', packageName: reviewed.packageName } },
      { packageProvenance: { kind: 'local-archive', packageName: '@other/agent' } },
    ]) {
      assert.equal(grantAgentAdapterNativeRuntime({ ...request, ...mismatch }), undefined);
    }
  });
}

test('quota authorization requires the selected account generation and fixed terminal input', async (t) => {
  const request = {
    pluginId: 'official.agent-kimi',
    contributionId: 'kimi',
    pluginInstanceId: 'pi_kimi',
    packageDigest: 'verified-host-inventory-digest',
    packageProvenance: {
      kind: 'catalog',
      catalogId: 'official.agent-kimi',
      packageName: '@clowder-ai/agent-kimi',
    },
    action: 'quota',
  };
  assert.equal(grantAgentAdapterNativeRuntime(request), undefined);
  const parent = resolve(tmpdir());
  const projectRoot = await mkdtemp(join(parent, 'agent-quota-grant-'));
  const oldRoot = process.env.CAT_CAFE_GLOBAL_CONFIG_ROOT;
  process.env.CAT_CAFE_GLOBAL_CONFIG_ROOT = projectRoot;
  t.after(async () => {
    if (oldRoot === undefined) delete process.env.CAT_CAFE_GLOBAL_CONFIG_ROOT;
    else process.env.CAT_CAFE_GLOBAL_CONFIG_ROOT = oldRoot;
    assert.equal(dirname(projectRoot), parent);
    await rm(projectRoot, { recursive: true, force: true });
  });
  const accountHome = join(projectRoot, 'isolated-account');
  const credential = join(accountHome, 'credentials', 'fixture.json');
  await mkdir(dirname(credential), { recursive: true });
  await writeFile(
    join(accountHome, 'config.toml'),
    '[providers.fixture]\ntype = "kimi"\n[providers.fixture.oauth]\nstorage = "file"\nkey = "fixture"\n',
  );
  await writeFile(credential, '{"access_token":"fake-initial"}');
  writeCatalogAccount(projectRoot, 'fixture-kimi', {
    authType: 'oauth',
    clientId: 'kimi',
    envVars: { KIMI_CODE_HOME: accountHome },
  });
  const owner = resolveKimiQuotaExecutionOwner(projectRoot, 'fixture-kimi');
  assert.ok(owner?.snapshot.credentialVersion);
  const account = {
    projectRoot,
    accountRef: owner.snapshot.accountRef,
    credentialVersion: owner.snapshot.credentialVersion,
    accountRevision: owner.snapshot.accountRevision,
  };
  assert.equal(
    grantAgentAdapterNativeRuntime({ ...request, account, packageProvenance: { kind: 'local-archive' } }),
    undefined,
  );
  const grant = grantAgentAdapterNativeRuntime({ ...request, account });
  assert.deepEqual(Object.keys(grant ?? {}), ['terminal']);
  await assert.rejects(
    grant.terminal.capture({ submit: '/login' }, new AbortController().signal),
    /Terminal input is not authorized/,
  );
  await assert.rejects(
    grant.terminal.capture({ submit: '/usage' }, AbortSignal.abort(new Error('fixture cancellation'))),
    /fixture cancellation/,
  );
  await writeFile(credential, '{"access_token":"fake-rotated"}');
  await assert.rejects(
    grant.terminal.capture({ submit: '/usage' }, new AbortController().signal),
    /kimi_quota_credential_changed/,
  );
});
