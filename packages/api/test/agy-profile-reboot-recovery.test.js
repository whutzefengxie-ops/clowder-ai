import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateWin32NativeTurnRetirement } from '../dist/domains/cats/services/agents/providers/agy-native/profile-turn/win32-process-identity.js';

const home = 'C:\\isolated\\profiles\\qa';
const born = '2026-11-30T03:06:18.4522560Z';
const boot = '2026-12-01T11:06:49.5000000Z';
const owner = { identity: { pid: 34572, ppid: 91, pgid: 0, startedAt: born } };
const noJob = { status: 'none' };

test('a verified later kernel boot retires a legacy AGY carrier without a Windows job link', () => {
  assert.equal(evaluateWin32NativeTurnRetirement(owner, home, [], noJob, boot).retired, true);
});

test('same boot, missing boot, and live ownership evidence keep the legacy carrier protected', () => {
  for (const value of [undefined, 'unknown', '2026-11-28T00:00:00.0000000Z', born]) {
    assert.equal(evaluateWin32NativeTurnRetirement(owner, home, [], noJob, value).retired, false);
  }
  const activeOwner = { pid: 34572, ppid: 91, startedAt: born, commandLine: null };
  const activeChild = { pid: 91, ppid: 34572, startedAt: boot, commandLine: null };
  const marker = { pid: 92, ppid: 1, startedAt: boot, commandLine: 'agy HOME=' + home };
  for (const rows of [null, [activeOwner], [activeChild], [marker]]) {
    assert.equal(evaluateWin32NativeTurnRetirement(owner, home, rows, noJob, boot).retired, false);
  }
  const unverified = { status: 'unverified', reason: 'job_still_owns_members' };
  assert.equal(evaluateWin32NativeTurnRetirement(owner, home, [], unverified, boot).retired, false);
});
