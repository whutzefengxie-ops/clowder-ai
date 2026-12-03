import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { findMonorepoRoot } from './monorepo-root.js';

/** Older installations stored private files under <workspace>/topics/wtopic_<id>. */
function effectiveWorkspaceRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CAT_CAFE_WORKSPACE_ROOT?.trim();
  return resolve(configured || findMonorepoRoot(process.cwd()));
}

function resolveTopicPrivateRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  return [join(effectiveWorkspaceRoot(env), 'topics')];
}

function comparable(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

/** `child` is the same as or below `parent` (case-insensitive on Windows). */
function isWithinPath(parent: string, child: string): boolean {
  const rel = relative(comparable(parent), comparable(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Canonicalize the deepest existing ancestor, then re-append the missing tail. */
async function canonicalizeExistingPrefix(target: string): Promise<string> {
  let current = resolve(target);
  const missing: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return missing.length > 0 ? join(real, ...missing.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      missing.push(basename(current));
      current = parent;
    }
  }
}

interface TopicPrivateRoots {
  readonly key: string;
  readonly lexical: string[];
  readonly canonical: string[];
}

let cachedRoots: TopicPrivateRoots | null = null;

async function topicPrivateRoots(env: NodeJS.ProcessEnv): Promise<TopicPrivateRoots> {
  const key = effectiveWorkspaceRoot(env);
  if (cachedRoots?.key === key) return cachedRoots;
  const lexical = resolveTopicPrivateRoots(env);
  const canonical = await Promise.all(lexical.map((root) => canonicalizeExistingPrefix(root)));
  cachedRoots = { key, lexical, canonical };
  return cachedRoots;
}

/**
 * Only a real topic directory is private.
 *
 * `topics/<topicId>/` uses the WorkTopic id space (`wtopic_...`); an ordinary
 * pre-existing directory such as `topics/legacy-project/` keeps its normal
 * workspace access. The pattern is the durable id shape, so the guard never
 * depends on a store read (and cannot be widened by a missing record).
 */
const TOPIC_DIR_SEGMENT = /^wtopic_[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

function insideTopicDir(root: string, candidate: string): boolean {
  if (!isWithinPath(root, candidate)) return false;
  const rel = relative(comparable(root), comparable(candidate));
  if (!rel) return false;
  const first = rel.split(sep)[0] ?? '';
  return TOPIC_DIR_SEGMENT.test(first);
}

/** Cheap, filesystem-free pre-check for one topic private directory. */
export function isTopicPrivatePathLexical(candidate: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveTopicPrivateRoots(env).some((root) => insideTopicDir(root, candidate));
}

/** Canonical check for callers that already resolved the real path. */
export async function isTopicPrivateCanonicalPath(
  canonicalCandidate: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const roots = await topicPrivateRoots(env);
  return roots.canonical.some((root) => insideTopicDir(root, canonicalCandidate));
}
