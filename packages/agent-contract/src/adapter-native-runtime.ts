import type { AcpSessionUpdate, AcpStopReason } from './acp.js';
import type { AgentAdapterDetection } from './adapter-declaration.js';

interface AgentAdapterAcpConfiguration {
  nativeSessionId: string;
  preferenceScope: string;
  configOptions?: unknown;
}

interface AgentAdapterAcpRuntime {
  open(
    input: {
      hostSessionId: string;
      resumeNativeSessionId?: string;
      startup?: { moduleUrl: string; config: Readonly<Record<string, string>> };
    },
    signal: AbortSignal,
  ): Promise<
    { ok: true; nativeSessionId: string } | { ok: false; code: 'resume_unavailable' | 'failed'; reason?: string }
  >;
  prompt(
    input: { hostSessionId: string; prompt: string },
    signal: AbortSignal,
  ): Promise<
    AsyncIterable<
      | { kind: 'update'; update: AcpSessionUpdate }
      | { kind: 'terminal'; stopReason: AcpStopReason; finalResponse: boolean }
    >
  >;
  readConfiguration?(hostSessionId: string, signal: AbortSignal): Promise<AgentAdapterAcpConfiguration>;
  setConfiguration?(
    input: { hostSessionId: string; configId: string; value: string },
    signal: AbortSignal,
  ): Promise<AgentAdapterAcpConfiguration>;
  cancel(hostSessionId: string): Promise<boolean>;
  release(hostSessionId: string): Promise<void>;
}

export interface AgentAdapterProcess {
  readonly stdout: AsyncIterable<Uint8Array>;
  readonly stderr: AsyncIterable<Uint8Array>;
  write(chunk: Uint8Array): Promise<void>;
  endInput(): Promise<void>;
  /** The Host reports one result after the child has exited. */
  readonly exit: AsyncIterable<{ code: number | null; signal: string | null }>;
  /** Resolve after the Host has confirmed child exit. */
  terminate(): Promise<void>;
}

/** Already bound to the admitted package, Host account, worktree and action. */
export interface AgentAdapterNativeRuntime {
  acp?: AgentAdapterAcpRuntime;
  /** The abort signal cancels launch. Activation and session release own the opened process. */
  openProcess?(
    input: { hostSessionId: string; args: readonly string[] },
    signal: AbortSignal,
  ): Promise<AgentAdapterProcess>;
  inspect?(signal: AbortSignal): Promise<AgentAdapterDetection['candidates'][number]['state']>;
  prepare?(
    input: { hostSessionId: string; resumeNativeSessionId?: string; instructions: string },
    signal: AbortSignal,
  ): Promise<{ agentFile?: string; nativeSessionId?: string; sessionFingerprint?: string; scopedMcpServer?: string }>;
  recordSessionFingerprint?(
    input: { hostSessionId: string; nativeSessionId: string; fingerprint: string },
    signal: AbortSignal,
  ): Promise<void>;
  run?(
    input: { hostSessionId: string; args: readonly string[]; stdin?: string },
    signal: AbortSignal,
  ): Promise<AsyncIterable<{ kind: 'record'; value: unknown } | { kind: 'exit'; code: number | null }>>;
  terminal?: {
    capture(input: { submit: string }, signal: AbortSignal): Promise<{ output: string; observedAt: number }>;
  };
}
