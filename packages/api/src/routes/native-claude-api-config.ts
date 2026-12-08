import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Local configuration evidence only; never validates a key over the network or
 * starts Claude (even `auth status` can migrate the user's settings file).
 */
export function readNativeClaudeConfiguration() {
  let settings: Record<string, unknown> = {};
  let configured: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(
      readFileSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'), 'utf8'),
    );
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      settings = value as Record<string, unknown>;
      if (settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env))
        configured = settings.env as Record<string, unknown>;
    }
  } catch {
    // Missing or unreadable settings still permit shell-provided API credentials.
  }
  const hasCredentials = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].some((key) => {
    const value = configured[key] ?? process.env[key];
    return typeof value === 'string' && value.trim().length > 0;
  });
  const model = process.env.ANTHROPIC_MODEL ?? configured.ANTHROPIC_MODEL ?? settings.model;
  const effort = process.env.CLAUDE_CODE_EFFORT_LEVEL ?? configured.CLAUDE_CODE_EFFORT_LEVEL ?? settings.effortLevel;
  return {
    hasCredentials,
    model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
    effort: typeof effort === 'string' && effort.trim() ? effort.trim() : undefined,
  };
}

export function hasNativeClaudeApiConfig(): boolean {
  return readNativeClaudeConfiguration().hasCredentials;
}
