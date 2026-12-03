import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { resolveCliEffortOverride } from '@cat-cafe/shared';
import { HostProviderLaunchRejected } from '../../../cats/services/agents/session-contract/types.js';
import { agentAdapterOpenResultSchema } from '../agent-adapter-session-wire.js';
import type { ResolveAgentAdapterV2Transport } from '../agent-adapter-v2-access.js';
import type { AgentAdapterV2HostContext } from '../agent-adapter-v2-session-provider.js';
import {
  type ClaudeV2ProcessScope,
  allowsClaudeV2NativeRead,
  createClaudeV2OpenProcess,
  hasClaudeV2ResumeTranscript,
  inspectPinnedClaudeExecutable,
  isClaudeV2ReadWorkspaceSeparated,
  withClaudeV2CatalogProcess,
} from './agent-adapter-claude-v2-process.js';

const pluginId = 'local.agent-claude-code-sdk-candidate';
const contributionId = 'claude-sdk';
export const claudeV2CatalogRef = Object.freeze({ pluginId, contributionId });
export const claudeV2NativeReadArchiveDigest =
  'sha512-2oDdIFgz/yrT01n76tAzFjXxw4JUuu9fub5OzHVhFlYi412HYCtwCCM5bj47QOE/Rl/UnGq7xWoZ3a5ueUwf+Q==';
type ModuleInvoke = Parameters<ResolveAgentAdapterV2Transport>[2];
type RegisteredTurns = Map<string, { key: string; instructions: string; requestedNativeSessionId?: string }>;

function rejected(reason: string): never {
  throw new HostProviderLaunchRejected(`Claude SDK V2 canary: ${reason}`);
}

function readScope(context: AgentAdapterV2HostContext | undefined, params: Record<string, unknown>) {
  const launch = context?.nativeLaunch;
  const account = context?.executionAccount;
  const preferences = launch?.executionPreferences;
  if (
    !context?.invocationId ||
    params.sessionId !== context.invocationId ||
    !launch?.durableSessionId ||
    !launch.projectRoot ||
    !launch.workingDirectory ||
    context.cwd !== launch.workingDirectory ||
    launch.unsupportedFeatures ||
    context.toolExecutionPolicy ||
    account?.authType !== 'api_key' ||
    preferences?.clientId !== 'anthropic' ||
    !preferences.model
  )
    rejected('role or frozen execution coordinates unavailable');
  const effort = resolveCliEffortOverride(
    preferences.clientId,
    preferences.model,
    preferences.effort,
    launch.reasoningEffortOverride,
  ).effective;
  return {
    scope: {
      catId: launch.catId,
      invocationId: context.invocationId,
      durableSessionId: launch.durableSessionId,
      projectRoot: launch.projectRoot,
      cwd: launch.workingDirectory,
      executionAccount: account,
      model: preferences.model,
      effort,
      unsupportedFeatures: false,
    } satisfies ClaudeV2ProcessScope,
    beforeProviderLaunch: launch.beforeProviderLaunch,
  };
}

function scopeKey(scope: ReturnType<typeof readScope>['scope']) {
  const { executionAccount, ...coordinates } = scope;
  return JSON.stringify([coordinates, executionAccount.accountRef, executionAccount.accountRevision]);
}

async function openSession(
  invokeModule: ModuleInvoke,
  admitted: RegisteredTurns,
  params: Record<string, unknown>,
  signal: AbortSignal,
  context: AgentAdapterV2HostContext | undefined,
) {
  if (context?.action !== 'openSession' || typeof params.instructions !== 'string')
    rejected('open request is outside its invocation');
  const { scope } = readScope(context, params);
  const { invocationId, model, effort, cwd } = scope;
  if (params.cwd !== cwd || params.model !== model || admitted.has(invocationId))
    rejected('open request does not match the frozen role');
  const { requestedNativeSessionId } = context;
  if (requestedNativeSessionId !== undefined) {
    signal.throwIfAborted();
    const exists = await hasClaudeV2ResumeTranscript(scope, requestedNativeSessionId);
    signal.throwIfAborted();
    if (!exists) return { ok: false, code: 'resume_unavailable', reason: 'Exact Claude Code session is unavailable' };
  }
  const result = agentAdapterOpenResultSchema.parse(
    await invokeModule('openSession', { ...params, model, effort }, signal),
  );
  if (result.ok)
    admitted.set(invocationId, {
      key: scopeKey(scope),
      instructions: params.instructions,
      requestedNativeSessionId,
    });
  return result;
}

async function startTurn(
  invokeModule: ModuleInvoke,
  admitted: RegisteredTurns,
  params: Record<string, unknown>,
  signal: AbortSignal,
  context: AgentAdapterV2HostContext | undefined,
  protectedHostPaths: readonly string[] | undefined,
) {
  if (context?.action !== 'startTurn' || typeof params.prompt !== 'string' || Object.hasOwn(params, 'nativeToolMode'))
    rejected('turn request is outside its invocation');
  const { scope, beforeProviderLaunch } = readScope(context, params);
  const { invocationId, model, effort } = scope;
  const prior = admitted.get(invocationId);
  if (!prior || prior.key !== scopeKey(scope) || params.invocationId !== invocationId)
    rejected('turn is not bound to the authorized session');
  const nativeRead = Boolean(
    protectedHostPaths &&
      allowsClaudeV2NativeRead(scope.catId) &&
      (await isClaudeV2ReadWorkspaceSeparated(scope, protectedHostPaths).catch(() => false)),
  );
  const openProcess = createClaudeV2OpenProcess(
    { ...scope, nativeRead, resumeNativeSessionId: prior.requestedNativeSessionId },
    protectedHostPaths,
  );
  admitted.delete(invocationId);
  await beforeProviderLaunch?.({
    v: 1,
    message: { body: params.prompt },
    nativeInstructions: [{ body: prior.instructions }],
    runtime: {
      provider: 'anthropic',
      carrier: 'agent_sdk',
      protocol: 'sdk-streaming-input',
      ...(!nativeRead ? { toolExecutionPolicy: 'read_only' } : {}),
      model,
      reasoningEffort: effort,
    },
    tools: { finalSurface: 'declared_only', declaredServerNames: [], catCafeSchemas: [] },
    providerNativeVisibility: 'unknown',
  });
  signal.throwIfAborted();
  return invokeModule('startTurn', nativeRead ? { ...params, nativeToolMode: 'native-read' } : params, signal, {
    openProcess,
  });
}

/** The package owns the SDK; the Host only vets the configured role and one native spawn. */
export function createClaudeV2CanaryTransport(
  archiveDigests: readonly string[],
  protectedHostPaths: readonly string[] = [],
): ResolveAgentAdapterV2Transport {
  return ({ instance, packageRecord }, declaration, invokeModule) => {
    if (
      process.platform !== 'win32' ||
      instance.pluginId !== pluginId ||
      packageRecord.pluginId !== pluginId ||
      declaration.id !== contributionId ||
      declaration.protocolVersion !== 2 ||
      packageRecord.provenance?.kind !== 'local-archive' ||
      !archiveDigests.includes(instance.packageDigest) ||
      packageRecord.packageDigest !== instance.packageDigest
    )
      return;

    const admitted: RegisteredTurns = new Map();
    const transport: NonNullable<ReturnType<ResolveAgentAdapterV2Transport>> = async (
      action,
      params,
      signal,
      context,
    ) => {
      switch (action) {
        case 'openSession':
          return openSession(invokeModule, admitted, params, signal, context);
        case 'startTurn':
          return startTurn(
            invokeModule,
            admitted,
            params,
            signal,
            context,
            instance.packageDigest === claudeV2NativeReadArchiveDigest ? protectedHostPaths : undefined,
          );
        case 'input':
          if (Array.isArray(params.images) && params.images.length)
            return { status: 'rejected', reason: 'invalid_input' };
          break;
        case 'release':
          if (typeof params.sessionId === 'string') admitted.delete(params.sessionId);
          break;
        case 'detect':
          return invokeModule(action, params, signal, { inspect: inspectPinnedClaudeExecutable });
        case 'catalog': {
          if (context?.action !== 'catalog') rejected('catalog request is outside its authorized scope');
          const cwd = await realpath(context.cwd);
          const requestId = randomUUID();
          const environmentDefaults = {
            model: process.env.ANTHROPIC_MODEL,
            effort: process.env.CLAUDE_CODE_EFFORT_LEVEL,
          };
          return withClaudeV2CatalogProcess(context.command, requestId, signal, (openProcess) =>
            invokeModule('catalog', { requestId, cwd, environmentDefaults }, signal, { openProcess }),
          );
        }
      }
      return invokeModule(action, params, signal);
    };
    return Object.assign(transport, {
      sessionLifetime: 'turn' as const,
      windowsProviderHosts: true as const,
      usesSessionInstructions: true as const,
    });
  };
}
