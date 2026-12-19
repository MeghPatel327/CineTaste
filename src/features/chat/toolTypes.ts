import { z } from "zod";
import type { MovieRow } from "@/features/movies/movieRepository";
import type { RecommendationProfileRow } from "@/features/recommendations/recommendationProfileRepository";

export type ToolAccessLevel = "read" | "write";

export type CacheInvalidationTarget =
  | "library"
  | "queue"
  | "dashboard"
  | "discover"
  | "profile"
  | "recommendations";

export interface ToolContext {
  signal?: AbortSignal;
  userId: number;
  username: string;
  role: string;
  turnCache?: {
    movies?: MovieRow[];
    profile?: RecommendationProfileRow | null;
  };
}

export interface EntityStateSnapshot {
  status?: string;
  rating?: number | null;
  watch_order_rank?: number | null;
  personal_review?: string;
}

export interface ToolExecutionOutcome<T = unknown> {
  status: "executed" | "replayed" | "failed" | "uncertain";
  data?: T;
  summary: string;
  error?: string;
  invalidate?: CacheInvalidationTarget[];
  entityId?: number;
  entityTitle?: string;
  updatedMovie?: MovieRow;
  previousState?: EntityStateSnapshot;
  resultingState?: EntityStateSnapshot;
}

export interface ToolMutationEvent {
  executionId?: string;
  proof?: string;
  toolName: string;
  operation: string;
  entityId?: number;
  entityTitle?: string;
  status: "executed" | "replayed" | "failed" | "uncertain";
  summary: string;
  invalidate: CacheInvalidationTarget[];
  updatedMovie?: MovieRow;
  previousState?: EntityStateSnapshot;
  resultingState?: EntityStateSnapshot;
  timestamp?: number;
}

export interface PendingConfirmation {
  actionId: string;
  confirmationToken: string;
  toolName: string;
  args: Record<string, unknown>;
  preview: string;
  entityId?: number;
  entityTitle?: string;
  expiresAt: string;
}

export interface ClarificationOption {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year?: number | null;
  overview?: string;
}

export interface AgentDiagnostics {
  totalDurationMs: number;
  contextFetchMs: number;
  modelCalls: number;
  modelDurationMs: number;
  toolCalls: number;
  toolDurationMs: number;
  timedOut: boolean;
}

export interface AgentTurnResult {
  reply: string;
  turnId?: string;
  toolExecutions: ToolMutationEvent[];
  pendingConfirmations: PendingConfirmation[];
  clarifications: ClarificationOption[];
  invalidate: CacheInvalidationTarget[];
  diagnostics?: AgentDiagnostics;
  operations?: Array<{
    id: string;
    step?: string;
    tool: string;
    expected?: unknown;
    actual?: unknown;
    summary: string;
    status: "PASS" | "FAIL" | "SKIPPED" | "CANCELLED" | "PENDING" | "UNCERTAIN";
  }>;
  task?: {
    key: string;
    state: "running" | "confirmation" | "complete" | "cancelled";
    completed: number;
    pending: number;
    retryAfterMs?: number;
  };
}

export interface ToolDefinition<TInput = any, TOutput = unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
  name: string;
  description: string;
  access: ToolAccessLevel;
  enabled: boolean;
  requiresConfirmation: boolean | ((args: TInput) => boolean);
  inputSchema: z.ZodType<TInput>;
  invalidate?: CacheInvalidationTarget[];
  buildConfirmationPreview?: (args: TInput, ctx: ToolContext) => Promise<{
    preview: string;
    entityId?: number;
    entityTitle?: string;
    stateFingerprint: string;
  }>;
  execute: (
    args: TInput,
    ctx: ToolContext,
    meta?: { idempotencyKey?: string }
  ) => Promise<ToolExecutionOutcome<TOutput>>;
}
