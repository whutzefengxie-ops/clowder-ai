import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type CatConfig, catRegistry } from '@cat-cafe/shared';
import type { AgentAdapterNativeRuntime } from '@clowder-ai/agent-contract';
import { isCatAvailable } from '../../../../config/cat-config-loader.js';
import { resolveCliCommand } from '../../../../utils/cli-resolve.js';
import { buildChildEnv } from '../../../../utils/cli-spawn.js';
import { resolveWindowsSpawnPlan } from '../../../../utils/cli-spawn-win.js';
import { windowsProviderHostScopeFor } from '../../../../utils/windows-provider-host.js';
import {
  OPENCODE_AUTO_APPROVE_FLAG,
  probeOpenCodeAutoApproveSupport,
} from '../../../cats/services/agents/providers/opencode-auto-approval.js';
import { HostProviderLaunchRejected } from '../../../cats/services/agents/session-contract/types.js';
import { readOpenCodeImport } from '../../../cats/services/session/import/OpenCodeLocalSessionReader.js';
import { agentAdapterOpenResultSchema } from '../agent-adapter-session-wire.js';
import type { ResolveAgentAdapterV2Transport } from '../agent-adapter-v2-access.js';
import type { AgentAdapterV2HostContext } from '../agent-adapter-v2-session-provider.js';
import { launchWindowsAgentAdapterProcess } from './agent-adapter-claude-v2-process.js';

const pluginId = 'local.agent-opencode-run-json-candidate';
const contributionId = 'opencode-run-json';
const packageName = '@clowder-ai/agent-opencode-run-json-candidate';
const version = '0.1.0-alpha.1';
const contractVersion = '0.4.0-candidate.2';
const packageDigest = 'sha512-TL49D8APoD4fGpUW21dXrP37S9THNCbCikYNLnNm0nlrj6CU/jKAbnGNmbjv8eNXuPi7WfsGW35L6yQrk1hqYg==';
const cliDigest = 'fe1f4ea81aae4936aa0c0a8f83c921fe8284aedc50ab23e64c987e2c65b00f1a';
const operations = ['describe', 'detect', 'openSession', 'startTurn', 'cancel', 'release'];
const nativeId = /^ses_[a-zA-Z0-9]+$/;
const incompatibleEnv = [
  'OPENCODE_DB',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_PERMISSION',
];
const resumeUnavailable = {
  ok: false,
  code: 'resume_unavailable',
  reason: 'Exact OpenCode session is unavailable',
} as const;
export const openCodeV2CanaryRoleRef = `plugin:${pluginId}/${contributionId}` as const;

type Role = Pick<
  CatConfig,
  | 'clientId'
  | 'carrier'
  | 'agentProvider'
  | 'configurationSource'
  | 'accountBindingMode'
  | 'accountRef'
  | 'mcpSupport'
  | 'env'
  | 'cliConfigArgs'
  | 'cli'
>;
type OpenCodeLaunch = NonNullable<AgentAdapterV2HostContext['nativeLaunch']> & { openCodeInstructionsConfig?: string };
type OpenProcess = NonNullable<AgentAdapterNativeRuntime['openProcess']>;

function rejected(reason: string): never {
  throw new HostProviderLaunchRejected(`OpenCode Run JSON V2 canary: ${reason}`);
}

async function resolvePinnedExecutable(signal: AbortSignal) {
  signal.throwIfAborted();
  const command = resolveCliCommand('opencode');
  if (!command) return;
  const plan = resolveWindowsSpawnPlan(command, []);
  if (plan.shell || !isAbsolute(plan.command) || basename(plan.command).toLowerCase() !== 'opencode.exe')
    rejected('native executable is not verified');
  const executable = await realpath(plan.command);
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(executable, { signal })) sha.update(chunk);
  if (sha.digest('hex') !== cliDigest) rejected('native executable is not verified');
  return executable;
}

interface Dependencies {
  readEnvironment(): NodeJS.ProcessEnv;
  readRole(catId: string): Role | undefined;
  inspectResume: typeof readOpenCodeImport;
  resolveExecutable: typeof resolvePinnedExecutable;
  probe: typeof probeOpenCodeAutoApproveSupport;
}

const defaults: Dependencies = {
  readEnvironment: () => process.env,
  readRole: (id) => (isCatAvailable(id) ? catRegistry.tryGet(id)?.config : undefined),
  inspectResume: readOpenCodeImport,
  resolveExecutable: resolvePinnedExecutable,
  probe: probeOpenCodeAutoApproveSupport,
};

function assertRole(catId: string, deps: Dependencies) {
  const role = deps.readRole(catId);
  if (
    role?.agentProvider !== openCodeV2CanaryRoleRef ||
    role.clientId !== 'opencode' ||
    role.carrier !== 'cli' ||
    role.configurationSource !== 'native_tool' ||
    role.mcpSupport !== false ||
    role.accountRef ||
    role.accountBindingMode === 'override' ||
    role.cliConfigArgs?.length ||
    Object.keys(role.env ?? {}).length ||
    (role.cli && role.cli.command !== 'opencode')
  )
    rejected('saved role is not an active OpenCode canary');
}

async function readScope(
  context: AgentAdapterV2HostContext | undefined,
  params: Record<string, unknown>,
  deps: Dependencies,
) {
  const launch: OpenCodeLaunch | undefined = context?.nativeLaunch;
  const preferences = launch?.executionPreferences;
  if (
    !context?.invocationId ||
    context.invocationId !== params.sessionId ||
    !launch?.durableSessionId ||
    !launch.workingDirectory ||
    context.cwd !== launch.workingDirectory ||
    !isAbsolute(launch.workingDirectory) ||
    !launch.projectRoot ||
    !isAbsolute(launch.projectRoot) ||
    launch.unsupportedFeatures ||
    context.toolExecutionPolicy ||
    context.executionAccount ||
    Object.keys(context.accountEnv ?? {}).length ||
    preferences?.clientId !== 'opencode' ||
    !preferences.model ||
    preferences.model.startsWith('-') ||
    !launch.openCodeInstructionsConfig ||
    !isAbsolute(launch.openCodeInstructionsConfig)
  )
    rejected('frozen execution coordinates unavailable');

  assertRole(launch.catId, deps);
  const env = deps.readEnvironment();
  if (!env.XDG_DATA_HOME || !isAbsolute(env.XDG_DATA_HOME) || incompatibleEnv.some((key) => env[key]))
    rejected('native data authority is ambiguous');
  const [cwd, project, dataHome, config] = await Promise.all([
    realpath(launch.workingDirectory),
    realpath(launch.projectRoot),
    realpath(env.XDG_DATA_HOME),
    realpath(launch.openCodeInstructionsConfig),
  ]).catch(() => rejected('physical execution paths unavailable'));
  const catPart = launch.catId.replace(/[^a-zA-Z0-9._-]+/g, '-');
  const invocationPart = context.invocationId.replace(/[^a-zA-Z0-9._-]+/g, '-');
  const expectedConfig = join(project, '.cat-cafe', `oc-config-${catPart}-${invocationPart}`, 'opencode.json');
  const storage = join(dataHome, 'opencode');
  if (
    relative(expectedConfig, config) ||
    !(await lstat(config)).isFile() ||
    (existsSync(storage) && relative(storage, await realpath(storage)))
  )
    rejected('native state path is unsafe');
  return {
    catId: launch.catId,
    invocationId: context.invocationId,
    durableSessionId: launch.durableSessionId,
    cwd,
    project,
    dataHome,
    config,
    model: preferences.model,
  };
}

async function canResume(scope: Awaited<ReturnType<typeof readScope>>, id: string, deps: Dependencies) {
  if (!nativeId.test(id)) return false;
  const database = join(scope.dataHome, 'opencode', 'opencode.db');
  try {
    if (relative(database, await realpath(database)) || !(await lstat(database)).isFile()) return false;
    const { sessions } = await deps.inspectResume({ path: database, sessionId: id });
    return sessions[0]?.sessionId === id && !relative(scope.cwd, await realpath(sessions[0].projectPath));
  } catch {
    // The reader fails closed for missing, unreadable, busy and non-top-level sessions.
    return false;
  }
}

async function readNativeInstructions(scope: Awaited<ReturnType<typeof readScope>>) {
  const main = join(dirname(scope.config), 'system-prompt-l0.md');
  const addendum = join(scope.project, 'OPENCODE.md');
  try {
    const config = JSON.parse(await readFile(scope.config, 'utf8')) as { instructions?: unknown };
    if (!isDeepStrictEqual(config.instructions, [main, addendum])) rejected('frozen role instructions differ');
    const body = await readFile(main, 'utf8');
    if (!body.trim()) rejected('frozen role instructions are empty');
    const injectionDecision = 'runtime_config_instruction';
    const files = [{ body, injectionDecision }];
    if (existsSync(addendum)) files.push({ body: await readFile(addendum, 'utf8'), injectionDecision });
    return files;
  } catch (error) {
    if (error instanceof HostProviderLaunchRejected) throw error;
    rejected('frozen role instructions could not be read');
  }
}

export function createOpenCodeV2CanaryTransport(overrides: Partial<Dependencies> = {}): ResolveAgentAdapterV2Transport {
  const deps = { ...defaults, ...overrides };
  return ({ instance, packageRecord }, declaration, invokeModule) => {
    const { manifest, provenance } = packageRecord;
    if (
      process.platform !== 'win32' ||
      instance.pluginId !== pluginId ||
      packageRecord.pluginId !== pluginId ||
      instance.packageDigest !== packageDigest ||
      packageRecord.packageDigest !== packageDigest ||
      packageRecord.version !== version ||
      packageRecord.contractVersion !== contractVersion ||
      provenance?.kind !== 'local-archive' ||
      provenance.packageName !== packageName ||
      manifest?.pluginId !== pluginId ||
      manifest.version !== version ||
      manifest.contractVersion !== contractVersion ||
      manifest.runtime?.transport !== 'builtin' ||
      manifest.runtime.entrypoint !== 'src/index.mjs' ||
      declaration.id !== contributionId ||
      declaration.protocolVersion !== 2 ||
      !isDeepStrictEqual(declaration.operations, operations)
    )
      return;

    const admitted = new Map<string, { key: string; resume?: string }>();
    const transport: NonNullable<ReturnType<ResolveAgentAdapterV2Transport>> = async (
      action,
      params,
      signal,
      context,
    ) => {
      if (action === 'detect')
        return invokeModule(action, params, signal, {
          inspect: async (probeSignal) => {
            try {
              return (await deps.resolveExecutable(probeSignal))
                ? { status: 'ready', version: '2.4.3' }
                : { status: 'not-installed' };
            } catch {
              probeSignal.throwIfAborted();
              return { status: 'unavailable', reason: 'opencode_v2_native_pin_unavailable' };
            }
          },
        });
      if (action === 'release' && typeof params.sessionId === 'string') admitted.delete(params.sessionId);
      if (action !== 'openSession' && action !== 'startTurn') return invokeModule(action, params, signal);
      if (context?.action !== action) rejected('action is outside its invocation');
      signal.throwIfAborted();
      const scope = await readScope(context, params, deps);
      const { invocationId, catId, cwd, model } = scope;
      const key = JSON.stringify(scope);

      if (context.action === 'openSession') {
        const resume = context.requestedNativeSessionId;
        if (
          typeof params.instructions !== 'string' ||
          params.cwd !== context.cwd ||
          params.model !== model ||
          admitted.has(invocationId) ||
          !isDeepStrictEqual(
            params.resume,
            resume === undefined ? undefined : { nativeSessionId: resume, onUnavailable: 'fail' },
          )
        )
          rejected('open request is outside the frozen role');
        const available = resume === undefined || (await canResume(scope, resume, deps));
        signal.throwIfAborted();
        if (!available) return resumeUnavailable;
        const result = agentAdapterOpenResultSchema.parse(await invokeModule(action, params, signal));
        if (result.ok) admitted.set(invocationId, { key, resume });
        return result;
      }

      const prior = admitted.get(invocationId);
      const prompt = params.prompt;
      if (
        !prior ||
        prior.key !== key ||
        params.invocationId !== invocationId ||
        typeof prompt !== 'string' ||
        (params.model !== undefined && params.model !== model)
      )
        rejected('turn is not bound to its authorized session');
      const job = windowsProviderHostScopeFor(invocationId);
      if (!job || job.execution.catId !== catId) rejected('Windows invocation Job is unavailable');
      const sessionArgs = prior.resume ? ['--session', prior.resume] : [];
      const flags = ['run', '--standalone', ...sessionArgs, '-m', model, '--format', 'json'];
      const expected = [...flags, '--', prompt];
      admitted.delete(invocationId);
      let consumed = false;
      const openProcess: OpenProcess = async (request, launchSignal) => {
        launchSignal.throwIfAborted();
        if (consumed || request.hostSessionId !== invocationId || !isDeepStrictEqual(request.args, expected))
          rejected('arguments are outside the process grant');
        consumed = true;
        assertRole(catId, deps);
        const nativeInstructions = await readNativeInstructions(scope);
        const executable = await deps.resolveExecutable(launchSignal);
        if (!executable) rejected('native executable is unavailable');
        const capabilities = await deps.probe(executable, cwd, {
          OPENCODE_CONFIG: scope.config,
          XDG_DATA_HOME: scope.dataHome,
        });
        if (
          capabilities.standalone !== true ||
          capabilities.approvalFlag !== OPENCODE_AUTO_APPROVE_FLAG ||
          capabilities.cacheable === false
        )
          rejected('native capability does not match the candidate');
        await context.nativeLaunch?.beforeProviderLaunch?.({
          v: 1,
          message: { body: prompt },
          nativeInstructions,
          runtime: { provider: 'opencode', carrier: 'run_json', protocol: 'json', model },
          tools: { finalSurface: 'unknown' },
          providerNativeVisibility: 'unknown',
        });
        launchSignal.throwIfAborted();
        const host = await job.take();
        if (JSON.stringify(await readScope(context, params, deps)) !== key)
          rejected('native execution authority changed');
        launchSignal.throwIfAborted();
        const env = buildChildEnv(
          {
            OPENCODE_CONFIG: scope.config,
            XDG_DATA_HOME: scope.dataHome,
            OPENCODE_API_KEY: null,
            OPENCODE_BASE_URL: null,
          },
          { workingDirectory: cwd },
        );
        // The pinned CLI retains explicit denies with --auto, preserving the original headless default.
        const args = [...flags, OPENCODE_AUTO_APPROVE_FLAG, '--', prompt];
        return launchWindowsAgentAdapterProcess(host, { command: executable, args, cwd, env });
      };
      return invokeModule(action, params, signal, { openProcess });
    };
    return Object.assign(transport, {
      sessionLifetime: 'turn' as const,
      windowsProviderHosts: true as const,
      usesSessionInstructions: true as const,
    });
  };
}
