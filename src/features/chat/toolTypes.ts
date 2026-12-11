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
  userId: number;
  username: string;
  role: string;
  turnCache?: {
    movies?: MovieRow[];
    profile?: RecommendationProfileRow | null;
  };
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
}

export interface ToolMutationEvent {
  toolName: string;
  operation: string;
  entityId?: number;
  entityTitle?: string;
  status: "executed" | "replayed" | "failed" | "uncertain";
  summary: string;
  invalidate: CacheInvalidationTarget[];
  updatedMovie?: MovieRow;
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
