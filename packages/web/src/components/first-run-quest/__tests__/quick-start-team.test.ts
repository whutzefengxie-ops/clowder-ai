import { expect, it } from 'vitest';
import { initialState } from '../../hub-cat-editor.model';
import { resolveQuickStartModelDraft } from '../../settings/members/member-runtime-draft';
import { buildQuickStartTeamPlan } from '../native-onboarding';

const templates = [
  { id: 'ragdoll', name: 'Ragdoll', nickname: 'architect' },
  { id: 'maine-coon', name: 'Maine Coon', nickname: 'reviewer' },
  { id: 'siamese', name: 'Siamese', nickname: 'creative' },
  { id: 'turkish-van', name: 'Turkish Van', nickname: 'writer' },
].map((template) => ({
  ...template,
  avatar: '/avatars/default.png',
  color: { primary: '#123456', secondary: '#abcdef' },
  roleDescription: 'Role description',
  personality: 'Personality',
}));

const runtimes = [
  { id: 'claude', label: 'Claude', clientId: 'anthropic' as const },
  { id: 'codex', label: 'Codex', clientId: 'openai' as const },
  { id: 'kimi', label: 'Kimi', clientId: 'kimi' as const },
].map((runtime) => ({
  ...runtime,
  installed: true,
  models: [],
  readiness: { status: 'configured' as const, checkedAt: 1 },
}));

it('assigns the default three role slots to different ready clients and leaves supplements unselected', () => {
  const result = buildQuickStartTeamPlan(runtimes, templates, []);
  const selected = result.roleSlots.filter((slot) => slot.selected);
  expect(selected.map((slot) => [slot.slotKey, slot.runtime?.id])).toEqual([
    ['architect', 'claude'],
    ['reviewer', 'codex'],
    ['creative', 'kimi'],
  ]);
  expect(result.roleSlots.find((slot) => slot.id === 'template:turkish-van')).toMatchObject({ selected: false });
  expect(result.singleClientReuseMode).toBe(false);
});

it('assigns every core role to one ready client with distinct role keys and identities', () => {
  const result = buildQuickStartTeamPlan(
    [
      { ...runtimes[0], readiness: { status: 'login_required', checkedAt: 1 } },
      runtimes[1],
      { ...runtimes[2], installed: false },
    ],
    templates,
    [],
  );
  const selected = result.roleSlots.filter((slot) => slot.selected);
  expect(result.singleClientReuseMode).toBe(true);
  expect(result.detectedRuntimes.map((runtime) => runtime.selectable)).toEqual([false, true, false]);
  expect(selected.map((slot) => slot.runtime?.id)).toEqual(['codex', 'codex', 'codex']);
  expect(new Set(selected.map((slot) => slot.creationRequestKey)).size).toBe(3);
  expect(new Set(selected.map((slot) => slot.form.catId)).size).toBe(3);
  expect(new Set(selected.map((slot) => slot.form.mentionPatterns)).size).toBe(3);
});

it('keeps the role cards visible with a disabled start when no client is ready', () => {
  const result = buildQuickStartTeamPlan(
    runtimes.map((runtime) => ({ ...runtime, installed: false })),
    templates,
    [],
  );
  expect(result.roleSlots).toHaveLength(4);
  expect(result.roleSlots.every((slot) => !slot.runtime && !slot.selected && !slot.selectable)).toBe(true);
});

it('keeps a launcher requiring unfinished desktop setup out of the automatic roster', () => {
  const runtime = {
    id: 'desktop-setup-fixture',
    label: 'Desktop fixture',
    clientId: 'acp' as const,
    installed: true,
    models: [],
    dshDesktop: true,
    dshSetupSupported: true,
    acp: { command: 'dsh', startupArgs: ['--profile', 'acp'] },
  };
  const plan = buildQuickStartTeamPlan([runtime, runtimes[0]], templates, []);
  expect(plan.detectedRuntimes[0]).toMatchObject({ selectable: true, readyForQuickStart: false });
  expect(plan.roleSlots.filter(({ selected }) => selected).map(({ runtime }) => runtime?.id)).toEqual([
    'claude',
    'claude',
    'claude',
  ]);
});

it('groups both declared carrier choices without preselecting an unconfigured profile', () => {
  const choices = [
    { id: 'native-runtime', agyCarrier: 'native' as const },
    { id: 'acp-runtime', agyCarrier: 'acp' as const },
  ].map((runtime) => ({ ...runtime, clientId: 'google' as const, label: runtime.id, installed: true, models: [] }));
  const plan = buildQuickStartTeamPlan(choices, templates, []);
  expect(plan.roleSlots.every((slot) => !slot.selected)).toBe(true);
  expect(plan.detectedRuntimes.map((runtime) => runtime.agyCarriers)).toEqual([
    ['native', 'acp'],
    ['native', 'acp'],
  ]);
});

it('re-derives the effort controls when a Boolean-thinking model replaces an effort-capable model', () => {
  const runtime = { ...runtimes[2], selectable: true };
  const choices = ['k3', 'kimi-for-coding'].map((value) => ({ value, label: value }));
  const catalog = { status: 'live' as const, models: choices, defaultModel: 'k3', defaultEffort: 'high' };
  const form = { ...initialState(), clientId: runtime.clientId, cliEffort: 'max' };
  const original = resolveQuickStartModelDraft(form, runtime, catalog);
  expect(original.form.cliEffort).toBe('max');
  const changed = resolveQuickStartModelDraft(original.form, runtime, catalog, 'kimi-for-coding');
  expect(changed.form).toMatchObject({ defaultModel: 'kimi-for-coding', cliEffort: '' });
  expect(changed.capabilities.effortOptions).toBeNull();
  expect(changed.capabilities).not.toHaveProperty('speed');
});

it.each([
  undefined,
  'reported-model',
])('keeps Follow default with an empty optional model list (%s)', (defaultModel) => {
  const runtime = { ...runtimes[0], selectable: true };
  const form = { ...initialState(), clientId: runtime.clientId };
  const result = resolveQuickStartModelDraft(form, runtime, { status: 'configured', models: [], defaultModel });
  expect(result.form.defaultModel).toBe('');
  expect(result.effectiveModel).toBe(defaultModel);
  expect(result.capabilities.modelOptions).toEqual([{ value: '', label: 'Default' }]);
});

it('shows a reported model as a hint even when it is absent from the choices', () => {
  const runtime = { ...runtimes[0], selectable: true };
  const form = { ...initialState(), clientId: runtime.clientId };
  const catalog = {
    status: 'configured' as const,
    models: [],
    defaultModel: 'reported-model',
    defaultModelLabel: 'Reported model',
  };
  const result = resolveQuickStartModelDraft(form, runtime, catalog);
  expect(result.form.defaultModel).toBe('');
  expect(result.capabilities.defaultModelLabel).toBe('Reported model');
  expect(result.capabilities.modelOptions).toEqual([{ value: '', label: 'Default' }]);
  expect(
    resolveQuickStartModelDraft(form, runtime, { status: 'unavailable', models: [] }).capabilities.modelOptions,
  ).toEqual([{ value: '', label: 'Default' }]);
});

it('keeps a configured gateway model and effort as hints while persisting blank preferences', () => {
  const runtime = { ...runtimes[0], selectable: true, configuredModel: 'gateway/team-model', configuredEffort: 'high' };
  const form = { ...initialState(), clientId: runtime.clientId, defaultModel: '', cliEffort: '' };
  const catalog = {
    status: 'configured' as const,
    models: [{ value: 'gateway/team-model', label: 'Team model', efforts: [{ value: 'high', label: 'High' }] }],
  };
  const draft = resolveQuickStartModelDraft(form, runtime, catalog);
  expect(draft.form).toMatchObject({ defaultModel: '', cliEffort: '' });
  expect(draft.capabilities).toMatchObject({ defaultModelLabel: 'gateway/team-model', defaultEffortLabel: 'high' });
});

it('keeps an explicitly typed gateway model absent from the catalog', () => {
  const runtime = { ...runtimes[0], selectable: true };
  const form = { ...initialState(), clientId: runtime.clientId, defaultModel: '' };
  const catalog = { status: 'configured' as const, models: [] };
  const draft = resolveQuickStartModelDraft(form, runtime, catalog, ' gateway/private-model ', true);
  expect(draft.form.defaultModel).toBe('gateway/private-model');
  expect(draft.capabilities.modelOptions).toContainEqual({
    value: 'gateway/private-model',
    label: 'gateway/private-model',
  });
});

it('reuses a ready CLI instead of silently selecting a profile with a required model', () => {
  const result = buildQuickStartTeamPlan([{ ...runtimes[0], requiresExplicitModel: true }, runtimes[1]], templates, []);
  expect(result.detectedRuntimes[0]).toMatchObject({ selectable: true, readyForQuickStart: false });
  expect(result.roleSlots.filter(({ selected }) => selected).map(({ runtime }) => runtime?.id)).toEqual([
    'codex',
    'codex',
    'codex',
  ]);
});
