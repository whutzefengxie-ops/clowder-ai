import { applyCodexAccountRequirements, validateCodexOAuthRequirements } from './codex-account-environment.js';
import { readCodexAccountIdentity } from './codex-account-identity.js';
import { codexConfigRecord, readCodexLaunchProjection } from './codex-launch-config.js';

/** This selects CLI-owned authentication; it does not verify a provider credential. */
export function usesNativeCodexThirdPartyProvider(home: string, cwd: string, args: readonly string[]): boolean {
  const { config, requirements } = readCodexLaunchProjection(home, cwd, args, { nativeHome: process.env.HOME });
  return nativeCodexProviderOwnsAuthentication(config, requirements);
}

export function nativeCodexProviderOwnsAuthentication(
  config: Record<string, unknown>,
  requirements: Record<string, unknown>,
): boolean {
  return !!admittedNativeCodexProvider(config, requirements);
}

function admittedNativeCodexProvider(config: Record<string, unknown>, requirements: Record<string, unknown>) {
  const id = requirements.model_provider ?? config.model_provider ?? 'openai';
  if (typeof id !== 'string' || !id || id === 'openai' || id === 'openai_https') return;
  // Organization or user policy requiring a ChatGPT principal still needs its identity check.
  if ([config, requirements].some(requiresChatGptIdentity)) return;
  // This bounded projection cannot certify how native policy admits a custom
  // provider under an organization login allowlist. Keep the identity gate.
  if (requirements.allowed_login_methods !== undefined) return;
  // Requirements replace a provider definition; do not borrow missing fields from user config.
  const provider = nativeCodexProviderDefinition(config, requirements, id);
  if (provider.requires_openai_auth !== undefined && provider.requires_openai_auth !== false) return;
  if (typeof provider.base_url !== 'string') return;
  if (provider.wire_api !== undefined && provider.wire_api !== 'responses') return;
  try {
    const endpoint = new URL(provider.base_url);
    if (['https:', 'http:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password) return provider;
  } catch {
    return;
  }
}

function requiresChatGptIdentity(layer: Record<string, unknown>): boolean {
  return Boolean(
    (layer.forced_login_method && layer.forced_login_method !== 'api') || layer.forced_chatgpt_workspace_id,
  );
}

/** Fast requires both an official effective route and its verified local file-store OAuth identity. */
export function readNativeCodexOfficialOAuth(
  home: string,
  cwd: string,
  args: readonly string[] = [],
): { model?: string } | undefined {
  if (args.some((arg) => arg === '--oss' || arg === '--local-provider' || arg.startsWith('--local-provider='))) return;
  try {
    const { config, requirements, model } = readCodexLaunchProjection(home, cwd, args);
    const effective = applyCodexAccountRequirements(config, requirements);
    validateCodexOAuthRequirements(effective, requirements);
    if (effective.cli_auth_credentials_store !== undefined && effective.cli_auth_credentials_store !== 'file') return;
    if (readCodexAccountIdentity(home)) return model ? { model } : {};
  } catch {
    // An unreadable or third-party configuration cannot establish official OAuth eligibility.
  }
}

function nativeCodexProviderDefinition(
  config: Record<string, unknown>,
  requirements: Record<string, unknown>,
  id: string,
) {
  const definitions = codexConfigRecord(requirements.model_providers);
  return codexConfigRecord(
    Object.hasOwn(definitions, id) ? definitions[id] : codexConfigRecord(config.model_providers)[id],
  );
}

const hostCodexEnvironmentKeys = new Set([
  'APPDATA',
  'CODEX_HOME',
  'COMSPEC',
  'HOME',
  'INIT_CWD',
  'LOCALAPPDATA',
  'PATH',
  'PATHEXT',
  'PROGRAMDATA',
  'PWD',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERPROFILE',
]);

function nativeCodexProviderCredential(key: unknown) {
  if (
    typeof key !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
    hostCodexEnvironmentKeys.has(key.toUpperCase()) ||
    /^(?:CAT_CAFE_|CLOWDER_|NODE_|NPM_|LD_|DYLD_)/i.test(key)
  )
    return;
  const value = process.env[key];
  if (value?.trim()) return { [key]: value };
}

/** Discovery checks the same credential that the native child can inherit. */
export function nativeCodexProviderReadiness(config: Record<string, unknown>, requirements: Record<string, unknown>) {
  const provider = admittedNativeCodexProvider(config, requirements);
  if (!provider) return;
  return provider.env_key === undefined || nativeCodexProviderCredential(provider.env_key)
    ? ('configured' as const)
    : ('login_required' as const);
}

/** Only the selected native provider's explicitly configured credential may cross the process boundary. */
export function readNativeCodexProviderEnvironment(home: string, cwd: string, args: readonly string[]) {
  try {
    const { config, requirements } = readCodexLaunchProjection(home, cwd, args);
    const provider = admittedNativeCodexProvider(config, requirements);
    return nativeCodexProviderCredential(provider?.env_key) ?? {};
  } catch {
    return {};
  }
}
