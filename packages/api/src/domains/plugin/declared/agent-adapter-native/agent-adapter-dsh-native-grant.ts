import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { resolveInvokeCapabilityRoot } from '../../../../config/capabilities/invoke-capability-root.js';
import { readDshCheckBinding } from '../../../../routes/dsh-check-launch.js';
import { DSH_DESKTOP_RUNTIME } from '../../../../routes/dsh-desktop-runtime.js';
import {
  dshDesktopL0Compatibility,
  findDshDesktopCommands,
  resolveDshDesktopLaunch,
} from '../../../../utils/dsh-desktop-launch.js';
import { AgentAdapterAcpClient as AcpClient } from '../../../cats/services/agents/providers/acp/AcpChildLauncher.js';
import { resolveAcpBootstrapCwd } from '../../../cats/services/agents/providers/acp/acp-bootstrap-cwd.js';
import {
  resolveAcpBootstrap,
  verifyAcpBootstrap,
} from '../../../cats/services/agents/providers/acp/bootstrap/acp-bootstrap-context.js';
import { describeDshResumeFailure } from '../../../cats/services/agents/providers/acp/dsh/dsh-resume-failure.js';
import type { AgentServiceOptions } from '../../../cats/services/types.js';
import type { AgentAdapterRuntimeGrant } from '../agent-adapter-access.js';
import { createAgentAdapterAcpRuntime } from './agent-adapter-acp-runtime.js';

type Acp = ReturnType<typeof createAgentAdapterAcpRuntime>;
type SavedLaunch = NonNullable<AgentServiceOptions['registeredAcpLaunch']>;
type SessionLaunch = {
  catId: string;
  cwd: string;
  instructions: string;
  saved: SavedLaunch;
  packageRoot: string;
};
const activations = new WeakMap<AbortSignal, { acp: Acp; launches: Map<string, SessionLaunch> }>();

export async function findDshAdapterDesktop() {
  const commands = await findDshDesktopCommands();
  const [command] = commands;
  if (!command) return { state: { status: 'not-installed' } as const };
  if (commands.length > 1) return { state: { status: 'unavailable', reason: 'dsh_setup_desktop_ambiguous' } as const };
  const startupArgs = ['--profile', 'acp'];
  const compatibility = dshDesktopL0Compatibility(command, startupArgs);
  if (!compatibility?.supported)
    return { state: { status: 'unavailable', reason: 'dsh_desktop_version_unsupported' } as const };
  return { command, startupArgs, state: { status: 'ready', version: compatibility.desktopVersion } as const };
}

/** Normal member sessions keep the saved member patch; connection checks add their own guard. */
export function buildDshDesktopStartupPatch(input: {
  patch: ReturnType<typeof readDshCheckBinding>['patch'];
  bridge: { name: string; config: Record<string, unknown> };
  credentials?: string;
  asset: string;
  marker: string;
  body: string;
}) {
  return JSON.stringify([
    ...input.patch.map((row) => {
      if (input.credentials && 'insert' in row)
        return { insert: [{ ...input.bridge, name: pathToFileURL(input.credentials).href }] };
      return row;
    }),
    {
      insert: [
        {
          id: 'clowder-l0-series',
          name: pathToFileURL(input.asset).href,
          config: { marker: input.marker, body: input.body },
        },
      ],
    },
  ]);
}

async function createDesktopClient(
  launch: SessionLaunch,
  startup: Parameters<Acp['open']>[0]['startup'],
  signal: AbortSignal,
) {
  const { config, environment, projectRoot } = launch.saved;
  const args = config.startupArgs;
  const desktop = resolveDshDesktopLaunch(config.command, []);
  const compatibility = dshDesktopL0Compatibility(config.command, args);
  if (!desktop || !compatibility?.supported) throw new Error('DSH Desktop version or launch is unsupported');

  const home = environment?.DSH_HOME;
  const patch = args[3];
  const directory = join(await resolveInvokeCapabilityRoot(projectRoot), '.cat-cafe', 'dsh-desktop');
  if (
    !home ||
    !isAbsolute(home) ||
    dirname(resolve(home)) !== resolve(directory) ||
    args.length !== 4 ||
    args[2] !== '--patch' ||
    !patch ||
    dirname(resolve(patch)) !== resolve(home) ||
    !(await lstat(home)).isDirectory() ||
    !(await lstat(patch)).isFile() ||
    (await realpath(home)) !== join(await realpath(directory), basename(home))
  )
    throw new Error('DSH Desktop requires a saved managed member configuration');

  const binding = readDshCheckBinding({ command: config.command, args, cwd: projectRoot, env: { DSH_HOME: home } });
  const bridge = binding.patch.flatMap((row) => ('insert' in row ? row.insert : []))[0];
  if (
    !bridge ||
    dirname(fileURLToPath(bridge.name)) !== resolve(directory) ||
    bridge.config.nativeScope !== dirname(dirname(dirname(desktop.args[1])))
  )
    throw new Error('DSH Desktop saved credential bridge is not from the managed setup');

  if (!startup) throw new Error('DSH startup module is required');
  const module = fileURLToPath(startup.moduleUrl);
  const asset = join(await realpath(launch.packageRoot), 'src', 'dsh-l0-series.mjs');
  const marker = '<!-- clowder-l0:' + createHash('sha256').update(launch.instructions).digest('hex') + ' -->';
  if (
    (await realpath(module)) !== asset ||
    startup.config.body !== launch.instructions ||
    startup.config.marker !== marker
  )
    throw new Error('DSH startup request is outside the Host grant');

  const cwd = await realpath(launch.cwd);
  const profile = 'dsh-adapter-' + launch.catId;
  const preparedEnv = {
    ...Object.fromEntries(
      ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'SystemDrive', 'OS', 'ProgramFiles']
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]]),
    ),
    ...desktop.env,
    DSH_HOME: home,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    DSH_TELEMETRY_DISABLED: '1',
    NO_PROXY: '127.0.0.1,localhost',
  };
  const verified =
    process.platform === 'win32' && process.env.CAT_CAFE_DSH_ACP_BOOTSTRAP_ROOT
      ? verifyAcpBootstrap(
          resolveAcpBootstrap(projectRoot, profile, config, ''),
          profile,
          undefined,
          undefined,
          false,
          {
            command: desktop.command,
            args: [...desktop.args, ...args],
            env: preparedEnv,
          },
        )
      : undefined;
  const bootstrap = verified?.cwd ?? resolveAcpBootstrapCwd(projectRoot, profile);
  const token = randomUUID();
  const startupPath = join(bootstrap, 'dsh-identity-' + token + '.patch.json');
  const privateAsset = verified ? join(bootstrap, 'dsh-l0-' + token + '.mjs') : undefined;
  const privateBinding = verified ? join(bootstrap, 'dsh-binding-' + token + '.patch.yml') : undefined;
  const credentials =
    compatibility.desktopVersion === '0.2.3-alpha.2' ? join(bootstrap, 'dsh-credentials-' + token + '.mjs') : undefined;
  // Alpha.2 exposes the same root context under Cordis's public symbol. Keep the saved bridge unchanged.
  const credentialBody = credentials
    ? DSH_DESKTOP_RUNTIME.replace(
        "ctx.root.set('launchEnvironment', snapshot);",
        "const { Context } = await import(pathToFileURL(join(config.nativeScope, 'cordis/lib/index.js')).href);\n  ctx[Context.root].set('launchEnvironment', snapshot);",
      )
    : undefined;
  const content = buildDshDesktopStartupPatch({
    patch: verified ? [] : binding.patch,
    bridge,
    ...(credentials ? { credentials } : {}),
    asset: privateAsset ?? asset,
    marker,
    body: launch.instructions,
  });
  let client: AcpClient | undefined;
  try {
    if (privateAsset) await writeFile(privateAsset, await readFile(asset), { flag: 'wx', mode: 0o600 });
    if (privateBinding) await writeFile(privateBinding, binding.patchText, { flag: 'wx', mode: 0o600 });
    if (credentials && credentialBody) await writeFile(credentials, credentialBody, { flag: 'wx', mode: 0o600 });
    await writeFile(startupPath, content, { flag: 'wx', mode: 0o600 });
    client = new AcpClient({
      command: desktop.command,
      args: [],
      cwd: bootstrap,
      stdinShutdownGraceMs: 45_000,
      preparedSpawn: {
        command: desktop.command,
        args: [
          ...desktop.args,
          '--profile',
          'acp',
          ...(privateBinding ? ['--patch', privateBinding] : []),
          '--patch',
          startupPath,
        ],
      },
      preparedEnv,
      verifyBootstrapCwd(command, startupArgs, env) {
        const checked = verified?.verifyCwd(command, startupArgs, env) ?? resolveAcpBootstrapCwd(projectRoot, profile);
        if (checked !== bootstrap) throw new Error('DSH ACP bootstrap directory changed');
      },
    });
    if (
      (await readFile(startupPath, 'utf8')) !== content ||
      (credentials && (await readFile(credentials, 'utf8')) !== credentialBody)
    )
      throw new Error('DSH ACP startup content changed');
    signal.throwIfAborted();
    await client.initialize();
    signal.throwIfAborted();
    const configurationScope = createHash('sha256')
      .update(
        JSON.stringify([
          'dsh-acp-v1',
          launch.catId,
          await realpath(home),
          cwd,
          compatibility.desktopVersion,
          binding.patchText,
        ]),
      )
      .digest('hex');
    return { client, cwd, configurationScope };
  } catch (error) {
    await client?.close().catch(() => {});
    throw error;
  } finally {
    await Promise.allSettled(
      [startupPath, privateAsset, privateBinding, credentials].map((path) => path && unlink(path)),
    );
  }
}

/** Start only a saved Desktop member under the catalog adapter's activation. */
export const grantAgentAdapterDshDesktop: AgentAdapterRuntimeGrant = (request) => {
  if (request.action === 'detect') {
    return {
      async inspect(signal) {
        signal.throwIfAborted();
        const { state } = await findDshAdapterDesktop();
        signal.throwIfAborted();
        return state;
      },
    };
  }
  const scope = request.hostSession;
  const catId = request.catId;
  const activation = request.activationSignal;
  if (!scope || !catId || activation.aborted) return;
  const key = JSON.stringify([catId, scope.sessionId]);
  let state = activations.get(activation);
  const action = request.action;
  if (action === 'openSession' || action === 'startTurn') {
    const options = scope.hostOptions;
    const saved = options?.registeredAcpLaunch;
    if (
      !saved ||
      !isAbsolute(scope.cwd) ||
      scope.executionAccount ||
      options.pluginNativeLaunch ||
      options.toolExecutionPolicy ||
      options.boundedWatcher ||
      options.liveCompanion ||
      options.requiredTools?.length ||
      options.cliConfigArgs?.length ||
      options.contentBlocks?.some((block) => block.type !== 'text') ||
      saved.config.transport === 'httpstream'
    )
      return;
    if (!state && action === 'openSession') {
      const launches = new Map<string, SessionLaunch>();
      const acp = createAgentAdapterAcpRuntime(
        ({ hostSessionId, startup }, signal) => {
          const launch = launches.get(hostSessionId);
          if (!launch) throw new Error('DSH ACP launch authorization is unavailable');
          return createDesktopClient(launch, startup, signal);
        },
        activation,
        (error) => (error.code === -32603 ? describeDshResumeFailure(error.data) : undefined),
      );
      state = { acp, launches };
      activations.set(activation, state);
    }
  }
  if (!state) return;
  const { acp, launches } = state;
  const packageRoot = request.packageRoot;
  const requireTurn = (hostSessionId: string) => {
    const launch = launches.get(key);
    if (
      action !== 'startTurn' ||
      !launch ||
      hostSessionId !== scope.sessionId ||
      launch.cwd !== scope.cwd ||
      !isDeepStrictEqual(launch.saved, scope.hostOptions?.registeredAcpLaunch)
    )
      throw new Error('DSH ACP turn is outside the Host grant');
    return launch;
  };
  return {
    acp: {
      async open(input, signal) {
        const saved = scope.hostOptions?.registeredAcpLaunch;
        if (
          action !== 'openSession' ||
          !saved ||
          !packageRoot ||
          input.hostSessionId !== scope.sessionId ||
          input.resumeNativeSessionId !== scope.resumeNativeSessionId ||
          launches.has(key)
        )
          return { ok: false, code: 'failed' };
        const launch = { saved, cwd: scope.cwd, instructions: scope.instructions, catId, packageRoot };
        launches.set(key, launch);
        let opened = false;
        try {
          const result = await acp.open({ ...input, hostSessionId: key }, signal, Boolean(input.resumeNativeSessionId));
          opened = result.ok;
          return result;
        } finally {
          if (!opened) launches.delete(key);
        }
      },
      ...(action === 'startTurn'
        ? {
            readConfiguration(hostSessionId: string, signal: AbortSignal) {
              requireTurn(hostSessionId);
              return acp.readConfiguration(key, signal);
            },
            setConfiguration(input: { hostSessionId: string; configId: string; value: string }, signal: AbortSignal) {
              requireTurn(input.hostSessionId);
              return acp.setConfiguration({ ...input, hostSessionId: key }, signal);
            },
          }
        : {}),
      async prompt(input, signal) {
        const launch = requireTurn(input.hostSessionId);
        if (input.prompt !== scope.prompt) throw new Error('DSH ACP turn is outside the Host grant');
        await scope.hostOptions?.beforeProviderLaunch?.({
          v: 1,
          message: { body: input.prompt },
          nativeInstructions: [{ body: launch.instructions, injectionDecision: 'native_l0_compiled' }],
          runtime: { provider: 'acp', carrier: 'acp', protocol: 'acp' },
          tools: { finalSurface: 'unknown' },
          providerNativeVisibility: 'unknown',
        });
        signal.throwIfAborted();
        return acp.prompt({ hostSessionId: key, prompt: input.prompt }, signal);
      },
      async cancel(hostSessionId) {
        return action === 'cancel' && hostSessionId === scope.sessionId && acp.cancel(key);
      },
      async release(hostSessionId) {
        if ((action !== 'release' && action !== 'openSession') || hostSessionId !== scope.sessionId) return;
        launches.delete(key);
        await acp.release(key);
      },
    },
  };
};
