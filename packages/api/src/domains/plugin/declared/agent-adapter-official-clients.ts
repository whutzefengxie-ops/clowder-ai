import type { CatConfig } from '@cat-cafe/shared';
import type { SessionImplementationRef } from '../../cats/services/agents/session-contract/implementation-registry.js';
import { resolveMemberSessionRef } from '../../cats/services/agents/session-contract/plugin-agent-provider.js';
import type { PluginPackageProvenance } from '../host-inventory/types.js';
import {
  type OpenCodeRunJsonRole,
  openCodeV2CanaryRole,
  usesDefaultOpenCodeRunJson,
} from './agent-adapter-native/opencode-run-json-role.js';

export const officialDshClient = {
  pluginId: 'official.agent-dsh',
  contributionId: 'dsh',
  catalogId: 'official.agent-dsh',
  packageName: '@clowder-ai/agent-dsh',
  command: 'dsh',
} as const;
export const dshDesktopAdapterRef = 'plugin:official.agent-dsh/dsh';
export const agyAdapterRef = 'plugin:official.agent-agy/agy';
export const codexAdapter = {
  pluginId: 'official.agent-codex',
  contributionId: 'codex',
  catalogId: 'official.agent-codex',
  packageName: '@clowder-ai/agent-codex',
} as const;
export const codexAdapterRef = 'plugin:official.agent-codex/codex';
export const scopedCodexExecDigest =
  'sha512-Kqdf2YhOoEkLrVLqLLmf4GTQUmsvIFgF1mEznMB0CNbq6CGn4qTk1nSGkKPhH19DlepNscujDwB9xBP2LwgYCA==';
export const claudeAdapterRef = 'plugin:official.agent-claude-code/claude-code';
export const kimiAdapter = { pluginId: 'official.agent-kimi', contributionId: 'kimi' } as const;
export const kimiAdapterRef = `plugin:${kimiAdapter.pluginId}/${kimiAdapter.contributionId}` as const;
/** Resolve execution ownership without mutating the saved member or consulting plugin readiness. */
export function resolveRuntimeMemberSessionRef(
  member: Pick<CatConfig, 'clientId' | 'carrier' | 'agentProvider'> & Partial<OpenCodeRunJsonRole>,
  legacy?: SessionImplementationRef,
  nested?: unknown,
): SessionImplementationRef | undefined {
  const saved = resolveMemberSessionRef(member.agentProvider, legacy, nested);
  if (saved !== undefined) return saved;
  if (member.clientId === 'kimi' && member.carrier !== 'acp') return kimiAdapter;
  if (nested === undefined && usesDefaultOpenCodeRunJson(member)) return openCodeV2CanaryRole;
}

// Exact Owner-installed archives approved for local use before catalog release.
const approvedLocalArchiveOwners = new Map([
  [scopedCodexExecDigest, codexAdapter.pluginId],
  [
    'sha512-RCizrilKZxGxU4nQX4SvhlJ4//7wphwHZ0QZznYRs7Zbhzhr6ua6Qf6UMnf7EING6d6/xn8SPiS6v/RHn94bGQ==',
    officialDshClient.pluginId,
  ],
  [
    'sha512-PELJjju5nFEhNNWzHwWR7CFnSz8/CU0BJUkomNMf6n8uf7ENUnOXRwMR/JU4NUcuKQEXKRtR8XJBZhseiyhoSA==',
    'official.agent-codex',
  ],
  [
    'sha512-wAnbBIcOb73/KLMGObk5ltJb8pVyIeeDA7z0147e87r7oJD/odCcg6hfSVjYOeztB8/8GMtCxtSGTrLbJcGiEQ==',
    'official.agent-claude-code',
  ],
  [
    'sha512-BGvOPCPp/ecLP5CyWF8iIarXWk9XTigi+2Ox4m17z2VX5STuQ/x4w7+X1/rRB4lHRoqcArjeIe0LN+M4hmaywg==',
    'official.agent-kimi',
  ],
  [
    'sha512-xP2z513dMsWAhdfGj9dRvcJqEk3adcJpASu0VYnBKKI4goujtSOJwZyRLDaSPKVEoiQ2CO+l3Frv47QPaPKpmQ==',
    'official.agent-agy',
  ],
  [
    'sha512-CrAXkXE/aGzFsPKwKeiFtAXU5otQytJfbzTXveMBMrmceuhUHmpNQNbfnPGscgAINdsTlicroCBtSJSfrqm6Ug==',
    'official.agent-kimi',
  ],
  [
    'sha512-MsliivGPT8QcJmKhpekAT1nNksOC9Ndgx1C1kkvzWjeIL6mKXN3g6ZVA5XtxWr6O3BjRhQXg7hmt+8gv7FgLXA==',
    'official.agent-agy',
  ],
  [
    'sha512-MxS+2ASOVDBpjeqeX5hvZ68YiXsi1a/s6CghKRBV1d2K7y1/xSeUn/WEZvG8RkgUjItBKorndGVJ67Ju5lntyA==',
    'official.agent-agy',
  ],
  [
    'sha512-+Lr0Ims0+r4qLWmoNlrYx1/OFXKypj7NqTexOqgXfdX8TJfQSj9vXWNOWZK/UR0v/n8mJ91/kwRlibgjb/k4cg==',
    officialDshClient.pluginId,
  ],
  [
    'sha512-i5m/uoXoMQneEPicy3SCHNMROmYfZFFqMv8/I+ZrV2kwZGRArXKb79vGGi5M/uEoq63xAq+YfhfPjpu43b6RnA==',
    officialDshClient.pluginId,
  ],
  [
    'sha512-uD2JX/MlKolXQ2EhcuF7Ul05zfXNgju57a5po6EKWGDxYSEHpI/Y5jpFvlv9AKIx6CDTnxQbqiGVXou6vrmRYQ==',
    'official.agent-claude-code',
  ],
  [
    'sha512-TdIsSWJNo/Z7VIn5nTe//IOfBYF5NVl6XCPBK07dy53ibgo2YMjZU4yOAG3Iip45ASRag0S69rkbH9HgH2q4DA==',
    'official.agent-codex',
  ],
]);

export const officialNativeClients = [
  {
    ...kimiAdapter,
    legacyDiscoveryId: 'kimi',
    catalogId: 'official.agent-kimi',
    packageName: '@clowder-ai/agent-kimi',
    command: 'kimi',
    terminalCommand: '/usage',
  },
  {
    ...codexAdapter,
    legacyDiscoveryId: 'codex',
    command: 'codex',
    terminalCommand: undefined,
  },
  {
    pluginId: 'official.agent-claude-code',
    legacyDiscoveryId: 'claude',
    contributionId: 'claude-code',
    catalogId: 'official.agent-claude-code',
    packageName: '@clowder-ai/agent-claude-code',
    command: 'claude',
    terminalCommand: undefined,
  },
  {
    pluginId: 'official.agent-agy',
    legacyDiscoveryId: 'agy-native',
    contributionId: 'agy',
    catalogId: 'official.agent-agy',
    packageName: '@clowder-ai/agent-agy',
    command: 'agy',
    terminalCommand: undefined,
  },
  { ...officialDshClient, legacyDiscoveryId: undefined, terminalCommand: undefined },
];

export function matchesOfficialAgentCatalog(
  client: Pick<(typeof officialNativeClients)[number], 'catalogId' | 'packageName'>,
  source: PluginPackageProvenance | undefined,
) {
  return (
    source?.kind === 'catalog' && source.catalogId === client.catalogId && source.packageName === client.packageName
  );
}

export function matchesOfficialAgentSource(
  ref: { pluginId: string; contributionId: string },
  client: { catalogId: string; packageName: string },
  source: PluginPackageProvenance | undefined,
  packageDigest: string,
) {
  if (matchesOfficialAgentCatalog(client, source)) return true;
  if (source?.kind !== 'local-archive' || approvedLocalArchiveOwners.get(packageDigest) !== ref.pluginId) return false;
  return officialNativeClients.some(
    (official) =>
      official.pluginId === ref.pluginId &&
      official.contributionId === ref.contributionId &&
      official.catalogId === client.catalogId &&
      official.packageName === client.packageName &&
      source.packageName === official.packageName,
  );
}
