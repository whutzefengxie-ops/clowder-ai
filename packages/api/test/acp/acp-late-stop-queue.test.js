import '../helpers/setup-cat-registry.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { InvocationTracker } from '../../dist/domains/cats/services/agents/invocation/InvocationTracker.js';
import { invokeSingleCat } from '../../dist/domains/cats/services/agents/invocation/invoke-single-cat.js';
import { pendingAcpStops } from '../../dist/domains/cats/services/agents/invocation/pending-acp-stops.js';
import { QueueProcessor } from '../../dist/domains/cats/services/agents/invocation/QueueProcessor.js';
import { lifecycleResponseIdempotencyKey } from '../../dist/domains/cats/services/agents/invocation/response-draft-settlement.js';
import { AcpAgentService } from '../../dist/domains/cats/services/agents/providers/acp/AcpAgentService.js';
import { AcpClient } from '../../dist/domains/cats/services/agents/providers/acp/AcpClient.js';
import { AcpProcessPool } from '../../dist/domains/cats/services/agents/providers/acp/AcpProcessPool.js';
import { AgentSessionBridgeService } from '../../dist/domains/cats/services/agents/session-contract/AgentSessionBridgeService.js';
import { AcpSessionProvider } from '../../dist/domains/cats/services/agents/session-contract/acp-session-provider.js';
import { queueRoutes } from '../../dist/routes/queue.js';
import { taskNativeCallbackFixture } from '../helpers/task-native-callback-fixture.js';

const providerFixture = fileURLToPath(new URL('../fixtures/codeagent-mock.mjs', import.meta.url));

async function until(predicate, description) {
  const deadline = Date.now() + 4000;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, description);
    await delay(10);
  }
}

async function exerciseLateExit(t, bridged, failedWrite) {
  const f = await taskNativeCallbackFixture(t);
  const tracker = new InvocationTracker();
  let oldAuth;
  const createAuth = f.registry.create.bind(f.registry);
  f.registry.create = async (...args) => {
    const auth = await createAuth(...args);
    if (args[1] === 'codex') oldAuth = auth;
    return auth;
  };
  let client, child;
  let signalChild;
  let childExit;
  let carrierStarts = 0;
  let lateSettlement;
  const signals = [];
  const poolKey = { projectPath: process.cwd(), providerProfile: 'late-stop' };
  const pool = new AcpProcessPool(
    { idleTtlMs: 1000 },
    { supportsMultiplexing: false },
    () =>
      (client = new AcpClient({
        command: process.execPath,
        args: [providerFixture, '--state-dir', process.env.USERPROFILE],
        cwd: process.env.USERPROFILE,
        spawnFn(command, args, options) {
          carrierStarts++;
          if (child) return spawn(command, args, { ...options, windowsHide: true });
          child = spawn(command, args, { ...options, windowsHide: true });
          const write = child.stdin.write.bind(child.stdin);
          child.stdin.write = (chunk, ...args) =>
            String(chunk).includes('"method":"session/cancel"') || write(chunk, ...args);
          childExit = once(child, 'exit');
          signalChild = child.kill.bind(child);
          // Hold the native signal past the timeout to reproduce the observed late exit.
          child.kill = (signal) => {
            signals.push(signal);
            return false;
          };
          return child;
        },
      })),
  );
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) signalChild();
    await childExit;
    await pool.closeAll();
  });
  const native = new AcpAgentService({
    catId: 'codex',
    pool,
    poolKey,
    projectRoot: process.cwd(),
    providerName: 'fixture',
    modelName: 'fixture',
  });
  const oldService = bridged
    ? new AgentSessionBridgeService({
        catId: 'codex',
        provider: new AcpSessionProvider({ catId: 'codex', service: native }),
        passHostOptions: true,
        resolveHostSession: () => ({ sessionId: 'old-host-session' }),
      })
    : native;
  const starts = [];
  const errors = [];
  const warnings = [];
  const emitted = [];
  const lifecycleUpdates = [];
  const router = {
    async resolveExplicitTargets(targets) {
      return targets;
    },
    async resolveConversationTargetsAtAdmission(targets) {
      return targets;
    },
    async ackCollectedCursors() {},
    async *routeExecution(userId, prompt, threadId, sourceId, targets, _intent, options) {
      const catId = targets[0];
      starts.push({ catId, sourceId });
      const service =
        catId === 'codex'
          ? oldService
          : {
              async *invoke() {
                yield { type: 'done', catId, timestamp: Date.now() };
              },
            };
      const stream = invokeSingleCat(
        {
          registry: f.registry,
          messageStore: f.messages,
          turnExecutionStore: f.turns,
          ordinaryTaskHandoffs: f.handoffs,
          apiUrl: 'http://fixture.invalid',
          sessionManager: {
            async get() {},
            async getOrCreate() {
              return {};
            },
            async store() {},
            async delete() {},
            resolveWorkingDirectory() {
              return process.cwd();
            },
          },
        },
        {
          catId,
          userId,
          threadId,
          prompt,
          service,
          isLastCat: true,
          signal: options.signalForCat?.(catId) ?? options.signal,
          parentInvocationId: options.parentInvocationId,
          a2aTriggerMessageId: sourceId,
          executionCausal: { triggerMessageId: sourceId },
          onLifecycleInvocationStarted: options.onLifecycleInvocationStarted,
        },
      );
      for await (const message of stream) {
        if (failedWrite) lateSettlement ??= pendingAcpStops.get(message);
        yield message;
      }
    },
  };
  const processor = new QueueProcessor({
    queue: f.queue,
    invocationTracker: tracker,
    invocationRecordStore: f.invocationRecords,
    router,
    messageStore: f.messages,
    turnExecutionStore: f.turns,
    taskStore: f.tasks,
    ordinaryTaskHandoffs: f.handoffs,
    socketManager: {
      broadcastAgentMessage(message) {
        emitted.push(message);
      },
      broadcastToRoom() {},
      emitToUser(userId, event, payload) {
        if (event === 'message_lifecycle_updated') lifecycleUpdates.push({ userId, message: payload.message });
      },
    },
    log: {
      info() {},
      warn(_fields, message) {
        warnings.push(message);
      },
      error(fields) {
        errors.push(fields.err?.message);
      },
    },
  });
  await f.app.register(queueRoutes, {
    threadStore: f.threads,
    invocationQueue: f.queue,
    invocationTracker: tracker,
    invocationRecordStore: f.invocationRecords,
    queueProcessor: processor,
    turnExecutionStore: f.turns,
    messageStore: f.messages,
    socketManager: { broadcastAgentMessage() {} },
  });
  const wakes = [];
  f.handoffs.deps.onExecutionReleased = (threadId) => {
    wakes.push(threadId);
    return processor.requestDrain(threadId);
  };
  const first = await f.send({ content: '#wait', targetCats: ['codex'] });
  assert.equal(first.statusCode, 200, first.body);
  await processor.requestDrain(f.home.id);
  await until(() => emitted.some((message) => message.content === 'waiting'), 'fixture ACP prompt did not start');
  const old = f.tasks.get(f.task.id).executionRef;
  assert.ok(f.turns.get(old.invocationId)?.providerStartedAt);
  const next = await f.app.inject({
    method: 'POST',
    url: '/api/callbacks/post-message',
    headers: { 'x-invocation-id': oldAuth.invocationId, 'x-callback-token': oldAuth.callbackToken },
    payload: {
      content: 'continue after close',
      targetCats: ['opus'],
      clientMessageId: 'late-handoff-successor',
      action: f.action,
    },
  });
  assert.equal(next.statusCode, 200, next.body);
  await processor.requestDrain(f.home.id);
  const stop = await f.app.inject({
    method: 'POST',
    url: `/api/threads/${f.home.id}/executions/live/${old.parentInvocationId}/cancel`,
    headers: { 'x-cat-cafe-user': 'native-user' },
    payload: { catId: 'codex', expectedInvocationId: old.invocationId },
  });
  assert.equal(stop.statusCode, 202, stop.body);
  assert.equal(stop.json().cancellationRequested, true);
  await until(() => signals.includes('SIGKILL'), 'the ACP carrier did not reach forced shutdown');
  await until(
    () =>
      emitted.some((message) => message.providerTeardown === 'unconfirmed') ||
      errors.some((error) => error?.includes('forced shutdown')),
    'expected an unconfirmed stop before native exit',
  );
  assert.equal(f.turns.get(old.invocationId).providerTeardownAt, undefined);
  assert.equal(f.tasks.get(f.task.id)?.executionRef?.invocationId, old.invocationId);
  assert.deepEqual(wakes, []);
  assert.equal(starts.length, 1);

  assert.equal((await f.invocationRecords.get(old.parentInvocationId)).status, 'running');
  assert.equal(processor.hasProcessingSlotReservation(f.home.id, 'codex', old.parentInvocationId), true);
  assert.equal(child.exitCode, null);
  const replyKey = lifecycleResponseIdempotencyKey(old.invocationId);
  const replyWriteFailed = failedWrite === 'commitLifecycleResponseTerminal';
  const originalReply = await f.messages.getByIdempotencyKey('native-user', f.home.id, replyKey);
  assert.equal(originalReply?.lifecycle?.status, 'processing');
  const replyWrites = [];
  let oldWrites = 0;
  if (replyWriteFailed) {
    const write = f.messages.commitLifecycleResponseTerminal.bind(f.messages);
    t.mock.method(f.messages, 'commitLifecycleResponseTerminal', (id, patch) => {
      if (id === originalReply.id && patch.invocationId === old.invocationId && patch.status === 'canceled') {
        replyWrites.push(patch);
        if (replyWrites.length === 1) throw new Error('transient original ACP reply write failure');
      }
      return write(id, patch);
    });
  } else if (failedWrite) {
    assert.ok(lateSettlement, 'the original unconfirmed Stop carries an ACP settlement');
    const write = f.turns[failedWrite].bind(f.turns);
    f.turns[failedWrite] = (invocationId, ...args) => {
      if (invocationId === old.invocationId && ++oldWrites === 1) throw new Error('transient original Stop write failure');
      return write(invocationId, ...args);
    };
  }
  const exitRequestedAt = Date.now();
  signalChild();
  await childExit;
  if (failedWrite) {
    const settled = await lateSettlement;
    assert.equal(settled?.invocationId, old.invocationId, `${failedWrite} must settle the original ACP child after retry`);
    assert.equal(settled.status, 'canceled');
    assert.equal(settled.terminalReason, 'user_cancel');
    assert.ok(settled.providerTeardownAt >= exitRequestedAt);
    assert.equal(settled.providerTeardownEvidence?.execution.invocationId, old.invocationId);
    if (replyWriteFailed) {
      await until(
        () => replyWrites.length === 2 || warnings.includes('[QueueProcessor] Late ACP Stop response remains pending'),
        'the Queue did not attempt the original reply terminal write',
      );
      assert.equal(replyWrites.length, 2, 'the Queue must retry the original reply terminal write');
      assert.deepEqual(replyWrites[1], replyWrites[0]);
    } else {
      assert.equal(oldWrites, 2);
    }
    assert.equal(carrierStarts, 1, 'settlement retries must reuse the exit of the original carrier');
  }
  await until(
    async () => starts.length === 2 && (await f.invocationRecords.get(old.parentInvocationId)).status !== 'running',
    'late native exit never settled the original Queue and Task',
  );
  const ended = f.turns.get(old.invocationId);
  assert.equal(ended.status, 'canceled');
  assert.equal(ended.terminalReason, 'user_cancel');
  assert.ok(ended.providerTeardownAt >= exitRequestedAt);
  assert.equal((await f.invocationRecords.get(old.parentInvocationId)).status, 'canceled');
  assert.equal(processor.hasProcessingSlotReservation(f.home.id, 'codex', old.parentInvocationId), false);
  const reply = await f.messages.getByIdempotencyKey('native-user', f.home.id, replyKey);
  assert.equal(reply.id, originalReply.id);
  assert.equal(reply.lifecycle.status, 'canceled');
  assert.equal(reply.lifecycle.reason, 'user_cancel');
  assert.match(reply.content, /\S/);
  assert.equal(
    (await f.turns.listResponsePending()).some((turn) => turn.invocationId === old.invocationId),
    false,
  );
  assert.equal(
    lifecycleUpdates.filter(
      ({ userId, message }) =>
        userId === 'native-user' && message.id === originalReply.id && message.lifecycle?.status === 'canceled',
    ).length,
    2,
    'the late settlement and Queue cleanup each publish one snapshot',
  );
  assert.equal(starts[1].sourceId, next.json().messageId);
  assert.equal(f.tasks.get(f.task.id)?.ownerCatId, 'opus');
  assert.equal(f.tasks.get(f.task.id)?.ownerRevision, 1);
  await processor.requestDrain(f.home.id);
  assert.equal(starts.length, 2);

  const replacement = await pool.acquire(poolKey);
  assert.notEqual(replacement.client.pid, child.pid);
  await replacement.release();
}

for (const failedWrite of ['recordProviderTeardown', 'transitionTerminal', 'commitLifecycleResponseTerminal']) {
  test(`late ACP Stop retries ${failedWrite} for its original child`, { timeout: 25_000 }, (t) =>
    exerciseLateExit(t, false, failedWrite),
  );
}

for (const bridged of [false, true]) {
  test(
    `late native ACP exit settles the accepted Stop and wakes the next work once, bridged=${bridged}`,
    { timeout: 25_000 },
    (t) => exerciseLateExit(t, bridged),
  );
}
