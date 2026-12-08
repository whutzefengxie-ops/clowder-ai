import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { type AccountConfig, builtinAccountFamilyForRef, builtinAccountIdForClient, type ClientId } from '@cat-cafe/shared';
import { resolveByAccountRef } from '../config/account-resolver.js';
import { readAccountStoreSnapshot } from '../config/account-store-snapshot.js';
import { resolveCatCatalogPath } from '../config/cat-catalog-store.js';
import { loadCatConfig, toAllCatConfigs } from '../config/cat-config-loader.js';
import { inspectCodexLogin } from '../config/codex-account-identity.js';
import { codexCanonicalPath, resolveCodexAccountLaunch } from '../config/codex-account-launch.js';
import { resolveActiveProjectRoot } from '../utils/active-project-root.js';

/** Defaults for configured members and detected local clients, without registration side effects. */
export function listNativeAccountDefaults(
  projectRoot: string,
  detectedClients: readonly string[] = [],
): Array<[string, AccountConfig]> {
  const path = resolveCatCatalogPath(resolveActiveProjectRoot());
  const cats = existsSync(path) ? Object.values(toAllCatConfigs(loadCatConfig(path))) : [];
  const clients = new Set([
    ...cats.filter((cat) => cat.id !== 'gpt-pro' && cat.cli).map((cat) => cat.clientId),
    ...detectedClients.map(builtinAccountFamilyForRef).filter((client) => client !== null),
  ]);
  const store = readAccountStoreSnapshot(projectRoot);
  return [...clients].flatMap((client) => {
    const id = builtinAccountIdForClient(client as ClientId);
    if (!id) return [];
    // A rejected ref is already exposed by the account catalog. Do not synthesize
    // it, or let that one ref hide healthy defaults from other configured tools.
    const verdict = store.inspect(id);
    if (verdict.state === 'rejected') return [];
    return !verdict.entry.account || verdict.entry.account.authType === 'oauth'
      ? [[id, { authType: 'oauth' as const, clientId: client as ClientId }] as [string, AccountConfig]]
      : [];
  });
}

export function inspectNativeAccountDefaults(projectRoot: string, detectedClients?: readonly string[]) {
  try {
    return { defaults: listNativeAccountDefaults(projectRoot, detectedClients) };
  } catch {
    return { defaults: [], error: '运行成员信息读不到，本机默认账号列表未能补全' };
  }
}

export function nativeCodexAccountView(projectRoot: string, id: string) {
  const account = resolveByAccountRef(projectRoot, id);
  if (!account) return { codexLoginStatus: 'unreadable' as const };
  try {
    const home = resolveCodexAccountLaunch(account, { cwd: projectRoot }).credentialHome;
    const observation = inspectCodexLogin(home, projectRoot);
    const officialHome = codexCanonicalPath(resolve(process.env.HOME || homedir(), '.codex'), projectRoot);
    const official = home === officialHome;
    return {
      codexLoginStatus: observation.status,
      nativeLogin: {
        home,
        officialDefault: official,
        ...(observation.identity ? { identity: observation.identity } : {}),
      },
      displayName: official ? 'Codex App 登录（本机默认）' : '本机默认登录',
    };
  } catch {
    return { codexLoginStatus: 'unreadable' as const, displayName: '本机默认登录' };
  }
}
