import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  resolveWorkspaceFilesystemPath,
  WorkspaceSecurityError,
} from '../dist/domains/workspace/workspace-security.js';
import { buildTree } from '../dist/routes/workspace.js';
import { findMonorepoRoot } from '../dist/utils/monorepo-root.js';

describe('workspace access to retained private topic directories', () => {
  let root = '';

  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'wt-private-'));
    await mkdir(join(root, 'topics', 'wtopic_a'), { recursive: true });
    await writeFile(join(root, 'topics', 'wtopic_a', 'note.txt'), 'secret');
    await symlink(join(root, 'topics', 'wtopic_a'), join(root, 'private-alias'), 'junction');
    await mkdir(join(root, 'topics', 'legacy-project'), { recursive: true });
    await writeFile(join(root, 'topics', 'legacy-project', 'readme.txt'), 'legacy');
    await mkdir(join(root, 'ordinary'), { recursive: true });
    await writeFile(join(root, 'ordinary', 'ok.txt'), 'ok');
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('keeps retained private files outside workspace access and allows ordinary topics directories', async () => {
    const previous = process.env.CAT_CAFE_WORKSPACE_ROOT;
    process.env.CAT_CAFE_WORKSPACE_ROOT = root;
    try {
      await assert.rejects(
        () => resolveWorkspaceFilesystemPath(root, 'topics/wtopic_a/note.txt'),
        (error) => error instanceof WorkspaceSecurityError && error.code === 'DENIED',
      );
      await assert.rejects(
        () => resolveWorkspaceFilesystemPath(root, 'private-alias/note.txt'),
        (error) => error instanceof WorkspaceSecurityError && error.code === 'DENIED',
      );
      const ordinary = await resolveWorkspaceFilesystemPath(root, 'ordinary/ok.txt');
      assert.ok(ordinary.endsWith('ok.txt'));
      const legacy = await resolveWorkspaceFilesystemPath(root, 'topics/legacy-project/readme.txt');
      assert.ok(legacy.endsWith('readme.txt'));
    } finally {
      if (previous === undefined) delete process.env.CAT_CAFE_WORKSPACE_ROOT;
      else process.env.CAT_CAFE_WORKSPACE_ROOT = previous;
    }
  });

  it('protects the fallback workspace root when CAT_CAFE_WORKSPACE_ROOT is unset', async () => {
    const previous = process.env.CAT_CAFE_WORKSPACE_ROOT;
    delete process.env.CAT_CAFE_WORKSPACE_ROOT;
    try {
      const effective = findMonorepoRoot(process.cwd());
      await assert.rejects(
        () => resolveWorkspaceFilesystemPath(effective, 'topics/wtopic_x/note.txt'),
        (error) => error instanceof WorkspaceSecurityError && error.code === 'DENIED',
      );
    } finally {
      if (previous === undefined) delete process.env.CAT_CAFE_WORKSPACE_ROOT;
      else process.env.CAT_CAFE_WORKSPACE_ROOT = previous;
    }
  });

  it('never lists the topic subtree in the workspace tree', async () => {
    const previous = process.env.CAT_CAFE_WORKSPACE_ROOT;
    await mkdir(join(root, 'topics', 'wtopic_a', 'nested'), { recursive: true });
    await writeFile(join(root, 'visible.txt'), 'ok');
    process.env.CAT_CAFE_WORKSPACE_ROOT = root;
    try {
      const tree = await buildTree(root, root, 0, 3);
      const names = tree.map((node) => node.name);
      assert.equal(names.includes('visible.txt'), true);
      assert.equal(names.includes('ordinary'), true);
      const topics = tree.find((node) => node.name === 'topics');
      assert.ok(topics);
      const children = (topics?.children ?? []).map((node) => node.name);
      assert.equal(children.includes('wtopic_a'), false);
      assert.equal(children.includes('legacy-project'), true);
    } finally {
      if (previous === undefined) delete process.env.CAT_CAFE_WORKSPACE_ROOT;
      else process.env.CAT_CAFE_WORKSPACE_ROOT = previous;
    }
  });
});
