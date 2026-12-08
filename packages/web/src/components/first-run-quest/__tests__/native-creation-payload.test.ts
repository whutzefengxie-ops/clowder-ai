import { expect, it } from 'vitest';
import { initialState } from '../../hub-cat-editor.model';
import { buildNativeCreationPayload } from '../native-creation-payload';

const ref = 'plugin:official.agent-claude-code/claude-sdk';
const adapter = { ref, isFirstParty: true, clientId: 'anthropic', carriers: ['sdk'] } as const;
const form = {
  ...initialState(),
  catId: 'sdk-quick-start',
  name: 'Quick start SDK member',
  displayName: 'Quick start SDK member',
  clientId: 'anthropic' as const,
  carrier: 'sdk' as const,
  configurationSource: 'native_tool' as const,
  acpAgentProvider: ref,
  mcpSupport: true,
};

it('builds a canonical standalone SDK native-profile payload with its declared MCP capability', () => {
  const payload = buildNativeCreationPayload(form, { adapter });
  expect(payload).toMatchObject({
    agentProvider: ref,
    configurationSource: 'native_tool',
    carrier: 'sdk',
    mcpSupport: true,
  });
  expect(payload).not.toHaveProperty('accountRef');
});

it('continues to reject per-operation approvals on the native profile', () => {
  expect(() => buildNativeCreationPayload({ ...form, executionApproval: 'ask_user' }, { adapter })).toThrow(
    /不支持逐项审批/,
  );
});
