// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const script = readFileSync(new URL('../../../public/pdl-app/chat-owners.js', import.meta.url), 'utf8');
const markdown = readFileSync(new URL('../../../public/pdl/library/markdown.js', import.meta.url), 'utf8');
const cats = [
  { id: 'review', name: 'Reviewer', handle: '@review', model: 'model-2', roleKind: 'reviewer' },
  { id: 'design', name: 'Designer', handle: '@design', model: 'model-1', roleKind: 'creative' },
  { id: 'make', name: 'Maker', handle: '@make', model: 'model-3', roleKind: 'architect' },
];

function harness() {
  const S = { popOn: {}, thread: 'thread-1', nativeSetupFrom: null, panel: null };
  const CS = { draft: { 'chat-input': '' } };
  const focusField = vi.fn();
  const actionFailure = vi.fn(() => false);
  const A = {
    guideEntryComplete: vi.fn(() => true),
    wsFile: vi.fn<(request: unknown) => Promise<boolean>>(async () => true),
  };
  const VM = { chatWelcome: () => ({ title: 'Welcome' }) };
  const action = vi.fn(async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    if (name === 'qsCreateThread') return { id: 'thread-1' };
    if (name === 'qsWorkspace') return { id: 'wt', root: 'G:/isolated' };
    if (name === 'compose') CS.draft['chat-input'] = String(args.v);
    if (name === 'send') CS.draft['chat-input'] = '';
    return true;
  });
  const context = createContext({
    crypto,
    h: (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    treeIn: vi.fn(),
    S,
    A,
    VM,
    INPUTS: {},
    focusField,
    chatActionFailure: actionFailure,
    action,
    CSFixture: CS,
    tc: (key: string) => key,
    render: vi.fn(),
    toast: vi.fn(),
  });
  const run = (code: string) => runInContext(code, context);
  run(markdown);
  run(script);
  run(`const chatAction = action, CS = CSFixture;
    const chatPort = { threadId: S.thread, action };
    const chatDataSnapshot = { chat: { threadId: S.thread, messages: [], loading: false, threads: [] }, project: {} };
    const chatDataEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const projectChatData = () => chatDataSnapshot.chat;
    if (typeof bindQuickStartShowcase === 'function') bindQuickStartShowcase();`);
  return { run, S, A, VM, focusField, action, actionFailure };
}

it('opens direct 0-member setup while keeping the replay manual', () => {
  const { run, S } = harness();
  run(`chatDataSnapshot.project.chatOwners = { onboarding: {
    demo: { autoEligible: true, status: 'not_started' },
    entry: { autoEligible: true, status: 'not_started' },
  } }; syncChatOwners();`);
  expect(S.popOn).toMatchObject({ guide: false, nativeSetup: true });
  expect(S.nativeSetupFrom).toBe('guide');
});

it('creates a conversation for the saved members, then sends the edited task through the actual composer action', async () => {
  const { run, A, VM, action } = harness();
  expect(await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`)).toBe(true);
  expect(action).toHaveBeenCalledWith(
    'qsCreateThread',
    expect.objectContaining({ cats: JSON.stringify(['review', 'design', 'make']) }),
  );
  expect(A.guideEntryComplete).toHaveBeenCalledOnce();
  expect(VM.chatWelcome()).toMatchObject({ showQuickStart: true });
  run(`A.qsPickPreset({ id: 'focus' }); INPUTS.qsPromptInput({target: {value: 'An edited task'}})`);
  expect(await run('A.qsStartCollab()')).toBe(true);
  const composed = action.mock.calls.find(([name]) => name === 'compose')?.[1];
  expect(composed?.v).toMatch(/^@design @make @review/);
  expect(composed?.v).toContain('An edited task');
  expect(composed?.v).toContain('clowder-first-show.html');
  expect(action.mock.calls.map(([name]) => name)).toContain('send');
  expect(VM.chatWelcome()).toMatchObject({ showQuickStart: false });
});

it('does not send without a workspace and keeps free chat available', async () => {
  const { run, action, VM, focusField } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  action.mockImplementation(async (name) => name !== 'qsWorkspace' && name !== 'qsPickDirectory');
  expect(await run('A.qsStartCollab()')).toBe(false);
  expect(action.mock.calls.some(([name]) => name === 'send')).toBe(false);
  run('A.qsSkip()');
  expect(VM.chatWelcome()).toMatchObject({ showQuickStart: false });
  expect(focusField).toHaveBeenCalledWith('chat-input');
});

it('rejects an escaped path and opens a readable in-workspace HTML result only once', async () => {
  const { run, A } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  await run('A.qsStartCollab()');
  await run(`syncQuickStartPreview([{ catId: 'design', content: 'Outside: ../unsafe.html' }]);`);
  expect(A.wsFile).not.toHaveBeenCalled();
  A.wsFile.mockResolvedValueOnce(false);
  const good = "syncQuickStartPreview([{ catId: 'design', content: 'Done: G:/isolated/clowder-first-show.html:9' }]);";
  await run(good);
  await run(good);
  await run(good);
  expect(A.wsFile).toHaveBeenCalledTimes(2);
  expect(A.wsFile).toHaveBeenCalledWith(
    expect.objectContaining({ p: 'clowder-first-show.html', w: 'wt', preview: true }),
  );
});

it('carries the edited first-show draft into a real project conversation after folder selection', async () => {
  const { run, action } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  run("INPUTS.qsPromptInput({ target: { value: 'Keep this edit' } })");
  action.mockImplementation(async (name) => {
    if (name === 'qsWorkspace') return { id: null };
    if (name === 'qsPickDirectory') return { path: 'G:/explicit-choice' };
    if (name === 'qsCreateThread') return { id: 'another-thread' };
    return true;
  });
  expect(await run('A.qsStartCollab()')).toBe(false);
  expect(action.mock.calls.some(([name]) => name === 'qsPickDirectory' || name === 'send')).toBe(false);
  expect(run('VM.quickStartShowcase().startLabel')).toBe('quickStart.showcase.connect');
  expect(await run('A.qsStartCollab()')).toBe(true);
  expect(action).toHaveBeenCalledWith('qsCreateThread', expect.objectContaining({ projectPath: 'G:/explicit-choice' }));
  expect(action).toHaveBeenCalledWith('thread', { id: 'another-thread' });
  expect(action.mock.calls.some(([name]) => name === 'send')).toBe(false);
  expect(run('S.quickStartShowcase')).toMatchObject({
    threadId: 'another-thread',
    promptText: 'Keep this edit',
    launched: false,
  });
});

it.each(['close', 'switch'])('decodes a Markdown href and drops pending previews on %s', async (interrupt) => {
  const { run, A } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  await run('A.qsStartCollab()');
  const reply = "syncQuickStartPreview([{ catId: 'design', content: '[open](G:/isolated/My%20Demo.html)' }]);";
  let finish: ((value: boolean) => void) | undefined;
  A.wsFile.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const opening = run(reply);
  expect(A.wsFile).toHaveBeenCalledWith(expect.objectContaining({ p: 'My Demo.html', w: 'wt', preview: true }));
  const request = A.wsFile.mock.calls[0][0] as { allowOpen: () => boolean };
  run("syncQuickStartPreview([{ catId: 'make', content: 'New: second.html' }]);");
  if (interrupt === 'close') run('S.quickStartShowcase.userClosedPanel = true;');
  else run("S.thread = 'unrelated';");
  expect(request.allowOpen()).toBe(false);
  finish?.(false);
  await opening;
  if (interrupt === 'close') await run(reply);
  else run("S.thread = 'thread-1';");
  await run('syncQuickStartPreview([]);');
  expect(A.wsFile).toHaveBeenCalledTimes(1);
  expect(run('S.quickStartShowcase.autoOpenedPath')).toBeNull();
});

it.each(['missing', 'rejected'])('keeps a new preview candidate while the first read is %s', async (failure) => {
  const { run, A, actionFailure } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  await run('A.qsStartCollab()');
  let finish: (() => void) | undefined;
  const error = new Error('Preview navigation failed');
  A.wsFile.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        finish = () => (failure === 'missing' ? resolve(false) : reject(error));
      }),
  );
  const first = run("syncQuickStartPreview([{ catId: 'design', content: 'First: yet-missing.html' }]);");
  run("syncQuickStartPreview([{ catId: 'make', content: 'Ready: finished.html' }]);");
  expect(A.wsFile).toHaveBeenCalledTimes(1);
  finish?.();
  await first;
  expect(A.wsFile).toHaveBeenCalledTimes(2);
  expect(A.wsFile).toHaveBeenLastCalledWith(expect.objectContaining({ p: 'finished.html', w: 'wt', preview: true }));
  expect(run('S.quickStartShowcase.autoOpenedPath')).toBe('finished.html');
  if (failure === 'rejected') expect(actionFailure).toHaveBeenCalledWith(error);
});

it('leaves the manually opened replay visible when eligible entry receipts change', () => {
  const { run, S } = harness();
  run(`chatDataSnapshot.project.chatOwners = { onboarding: {
    demo: { autoEligible: true, status: 'not_started' },
    entry: { autoEligible: true, status: 'not_started' },
  } }; syncChatOwners();`);
  run(`S.popOn.guide = true;
    chatDataSnapshot.project.chatOwners.onboarding = {...chatDataSnapshot.project.chatOwners.onboarding, entry: {autoEligible: true, status: 'pending'}};
    syncChatOwners();`);
  expect(S.popOn).toMatchObject({ guide: true, nativeSetup: true });
});

function completedTool(
  toolName: string,
  input: Record<string, string>,
  status = 'completed',
  detail = 'complete',
  resultExecutionRef = 'turn-one',
) {
  return [
    {
      catId: 'make',
      isStreaming: true,
      toolEvents: [
        { type: 'tool_use', toolName, toolUseId: 'call-one', executionRef: 'turn-one' },
        {
          type: 'tool_result',
          toolUseId: 'call-one',
          executionRef: resultExecutionRef,
          status,
          detail,
          inputDetail: JSON.stringify(input),
        },
      ],
    },
  ];
}

it.each([
  ['Write', 'file_path', 'ok'],
  ['fs/write_text_file', 'path', 'completed'],
])('opens a completed %s artifact whose result does not repeat the filename', async (tool, field, status) => {
  const { run, A } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  await run('A.qsStartCollab()');
  const messages = completedTool(
    tool,
    { [field]: 'G:/isolated/My First Show.html', content: 'See other.html' },
    status,
  );
  await run(`syncQuickStartPreview(${JSON.stringify(messages)});`);
  await run(`syncQuickStartPreview(${JSON.stringify(messages)});`);
  expect(A.wsFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ p: 'My First Show.html', w: 'wt', preview: true }),
  );
});

it.each([
  ['Read', 'completed', 'Existing: guide.html', 'turn-one', 'guide.html'],
  ['Bash', 'ok', 'Existing: guide.html', 'turn-one', 'guide.html'],
  ['Write', 'error', 'Failed: guide.html', 'turn-one', 'guide.html'],
  ['Write', 'completed', 'Existing: guide.html', 'unrelated-turn', 'guide.html'],
  ['Write', 'completed', 'complete', 'turn-one', '../outside.html'],
  ['Write', 'completed', 'complete', 'turn-one', 'notes.md'],
])('does not open artifacts from %s (%s, %s, %s, %s) unless it is a scoped successful write', async (tool, status, detail, turn, filePath) => {
  const { run, A } = harness();
  await run(`A.qsEnter({ cats: ${JSON.stringify(cats)}, from: 'guide' })`);
  await run('A.qsStartCollab()');
  const messages = completedTool(tool, { path: filePath, content: 'Unrelated: guide.html' }, status, detail, turn);
  await run(`syncQuickStartPreview(${JSON.stringify(messages)});`);
  expect(A.wsFile).not.toHaveBeenCalled();
});
