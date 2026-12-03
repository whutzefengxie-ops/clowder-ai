import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publishClaudeV2Snapshot } from '../src/domains/plugin/declared/agent-adapter-native/agent-adapter-claude-v2-import.js';

test(
  'Claude import honours a real Windows write handle and atomically preserves both files',
  {
    skip: process.platform !== 'win32',
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'f322-claude-copy-'));
    try {
      const source = join(root, "源文件-只读'.jsonl");
      const targetRoot = join(root, 'private');
      const destination = join(targetRoot, 'session.jsonl');
      const original = '{"synthetic":"old prompt and reply"}\n';
      await mkdir(targetRoot);
      await writeFile(source, original);
      const stillCurrent = async () => {};
      await assert.rejects(publishClaudeV2Snapshot(source, destination, stillCurrent, 'appended'), { code: 'ENOENT' });
      assert.deepEqual(await readdir(targetRoot), [], 'ready history must never be recreated from its older source');
      const writer = await open(source, 'r+');
      try {
        await assert.rejects(publishClaudeV2Snapshot(source, destination, stillCurrent), {
          code: 'SESSION_ACTIVE_WRITER',
        });
        assert.deepEqual(await readdir(targetRoot), []);
      } finally {
        await writer.close();
      }
      await assert.rejects(
        publishClaudeV2Snapshot(source, destination, async () => {
          throw new Error('selected role changed');
        }),
        /selected role changed/,
      );
      assert.deepEqual(await readdir(targetRoot), []);

      await publishClaudeV2Snapshot(source, destination, stillCurrent);
      assert.equal(await readFile(destination, 'utf8'), original);
      await publishClaudeV2Snapshot(source, destination, stillCurrent, 'exact');
      await writeFile(destination, '{"synthetic":"new V2 turn"}\n', { flag: 'a' });
      await assert.rejects(publishClaudeV2Snapshot(source, destination, stillCurrent), { code: 'EEXIST' });
      await assert.rejects(
        publishClaudeV2Snapshot(source, destination, stillCurrent, 'exact'),
        /does not match the authorized snapshot/,
      );
      await publishClaudeV2Snapshot(source, destination, stillCurrent, 'appended');
      assert.equal(await readFile(source, 'utf8'), original);
      assert.equal(await readFile(destination, 'utf8'), original + '{"synthetic":"new V2 turn"}\n');
      await writeFile(destination, original.replace('old', 'new'));
      await assert.rejects(
        publishClaudeV2Snapshot(source, destination, stillCurrent, 'appended'),
        /does not match the authorized snapshot/,
      );
      assert.deepEqual(await readdir(targetRoot), ['session.jsonl']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
