import { execFile } from 'node:child_process';
import {
  AGENT_ACCESS_PLUGIN_ID,
  type AgentAccessModelCatalog,
  agentAccessModelCatalogSchema,
} from '@clowder-ai/agent-contract';
import { type CatalogTarget, prepareAcpModelCatalogProbe } from '../../../routes/runtime-catalog-probe.js';
import { buildChildEnv } from '../../../utils/cli-spawn.js';
import { resolveWindowsSpawnPlan } from '../../../utils/cli-spawn-win.js';
import type { PluginRuntimeCarrierRouter } from '../carrier/runtime-carrier.js';
import { claudeV2CatalogRef } from '../declared/agent-adapter-native/agent-adapter-claude-v2-canary.js';
import type { createAgentAdapterV2Access } from '../declared/agent-adapter-v2-access.js';
import type { PluginInventoryStore } from '../host-inventory/ports.js';

type InvokeResult = { stdout: string; code?: number | string | null };

function runTrusted(command: string, args: string[], cwd: string): Promise<InvokeResult> {
  const plan = process.platform === 'win32' ? resolveWindowsSpawnPlan(command, args) : { command, args };
  return new Promise((resolve) => {
    execFile(
      plan.command,
      plan.args,
      {
        cwd,
        env: buildChildEnv(undefined, { workingDirectory: cwd }),
        shell: 'shell' in plan ? plan.shell : false,
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 4_000_000,
        encoding: 'utf8',
      },
      (error, stdout) => resolve({ stdout, code: error ? (error.code ?? 1) : 0 }),
    );
  });
}

function generationOf(instance: {
  pluginInstanceId: string;
  packageDigest: string;
  lifecycleRevision: number;
}): string {
  return [instance.pluginInstanceId, instance.packageDigest, instance.lifecycleRevision].join(':');
}

type CatalogInventory = Pick<PluginInventoryStore, 'readCurrentAuthority'>;
type ClaudeCatalog = Pick<ReturnType<typeof createAgentAdapterV2Access>, 'catalog' | 'catalogGeneration'>;

async function readCatalogAuthority(
  inventory: CatalogInventory,
  claude: ClaudeCatalog | undefined,
  kind: CatalogTarget['kind'] | undefined,
) {
  const instance = (await inventory.readCurrentAuthority(AGENT_ACCESS_PLUGIN_ID))?.instance;
  if (!instance || instance.activationState !== 'enabled' || instance.runtimeState !== 'healthy') return;
  const generation = generationOf(instance);
  if (kind !== 'claude') return { instance, generation };
  const providerGeneration = await claude?.catalogGeneration(claudeV2CatalogRef);
  if (providerGeneration) return { instance, generation: JSON.stringify([generation, providerGeneration]) };
}

/** Feed the cache the activation identities of Agent Access and its Claude provider. */
export function createAgentAccessModelCatalogGeneration(inventory: CatalogInventory, claude?: ClaudeCatalog) {
  return async (kind?: CatalogTarget['kind']) => (await readCatalogAuthority(inventory, claude, kind))?.generation;
}

/**
 * The active package owns model discovery and catalog projection. The Host
 * keeps executable, cwd, credentials and native I/O in provider-specific ports.
 */
export function createAgentAccessModelCatalogDiscovery(
  inventory: CatalogInventory,
  runtime: Pick<PluginRuntimeCarrierRouter, 'invoke'>,
  claude?: ClaudeCatalog,
) {
  const readGeneration = createAgentAccessModelCatalogGeneration(inventory, claude);
  return async (target: CatalogTarget): Promise<AgentAccessModelCatalog | undefined> => {
    const authority = await readCatalogAuthority(inventory, claude, target.kind);
    if (!authority) return;
    const { instance, generation } = authority;
    if (target.generation && target.generation !== generation) return undefined;
    const assertCurrent = async () => {
      if ((await readGeneration(target.kind)) !== generation) throw new Error('session_implementation_unavailable');
    };
    const acp = target.kind === 'acp' ? prepareAcpModelCatalogProbe(target) : undefined;
    const input = {
      operation: 'discover_model_catalog',
      client: target.kind,
      input: target.model ? { model: target.model } : {},
    };
    const ports =
      target.kind === 'codex'
        ? {
            async launch(request: { args: string[]; cwd?: string }) {
              if (
                !Array.isArray(request.args) ||
                request.args.length !== 2 ||
                request.args[0] !== 'debug' ||
                request.args[1] !== 'models' ||
                request.cwd !== undefined
              )
                throw new Error('codex_model_catalog_request_not_approved');
              await assertCurrent();
              return runTrusted(target.command, ['debug', 'models'], target.cwd);
            },
          }
        : acp
          ? {
              async describeAcp() {
                await assertCurrent();
                return acp.describe();
              },
              async selectAcpModel(model: string) {
                await assertCurrent();
                return acp.select(model);
              },
            }
          : {
              async readClaude() {
                await assertCurrent();
                const snapshot = await claude?.catalog(claudeV2CatalogRef, {
                  cwd: target.cwd,
                  command: target.command,
                });
                if (!snapshot) throw new Error('session_implementation_unavailable');
                return snapshot;
              },
            };
    try {
      const result = await runtime.invoke(instance.pluginInstanceId, 'discoverModelCatalog', { input, ...ports });
      await assertCurrent();
      return agentAccessModelCatalogSchema.parse(result);
    } finally {
      await acp?.close();
    }
  };
}
