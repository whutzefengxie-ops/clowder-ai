import type { TokenUsage } from '../../types.js';

export * from '@clowder-ai/agent-access/runtime/claude/claude-ndjson-parser';

// The Claude projection supplies costUsd only from the provider's reported bill.
export function withReportedClaudeCost(usage: TokenUsage): TokenUsage {
  return usage.costUsd === undefined ? usage : { ...usage, costEstimated: false };
}
