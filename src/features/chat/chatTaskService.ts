import { baserowCreate, baserowGet, baserowGetAll, baserowUpdate } from "@/lib/baserow";
import { env } from "@/lib/env";
import { validateActionKey } from "@/lib/actionKey";
import { hashString, withExclusiveReservation, IdempotencyError } from "@/lib/idempotency";
import { cancelPendingAction, executeConfirmedAction, newAgentCheckpoint, runAgentTurn } from "./agentOrchestrator";
import type { AgentCheckpoint, AgentOrchestratorOptions, ChatMessageInput } from "./agentOrchestrator";
import type { AgentTurnResult, ToolContext } from "./toolTypes";
import type { ScreenContextData } from "@/lib/screenContext";
import { remaining } from "./deadline";
import { ApiError } from "@/lib/ApiError";

interface TaskRow {
  id: number;
  user_id: number | string;
  task_hash: string;
  cancelled: boolean;
  expires_at: string;
  checkpoint: string;
}
interface TaskState {
  messages: ChatMessageInput[];
  screenContext?: ScreenContextData;
  agent: AgentCheckpoint;
  verifiedHistory?: AgentOrchestratorOptions["verifiedHistory"];
}

interface TaskRequest {
  deadline?: number;
  onProgress?: (result: AgentTurnResult) => void;
  key: string;
  messages?: ChatMessageInput[];
  screenContext?: ScreenContextData;
  confirmationToken?: string;
  cancel?: boolean;
}

function summarize(request: TaskRequest, agent: AgentCheckpoint, cancelled: boolean): AgentTurnResult {
  const executions = agent.executions;
  const succeeded = executions.filter(e => e.status === "executed" || e.status === "replayed");
  const pending = agent.pending && !cancelled ? [agent.pending] : [];
  const state = cancelled ? "cancelled" : agent.reply ? "complete" : pending.length ? "confirmation" : "running";
  return {
    reply: cancelled ? "Task cancelled. Completed operations are listed below." : agent.reply || pending[0]?.preview || "",
    toolExecutions: executions,
    operations: state === "running" ? undefined : [
      ...agent.results.map((result): NonNullable<AgentTurnResult["operations"]>[number] => ({
        id: result.id, step: result.step, tool: result.tool, expected: result.expected, actual: result.data,
        summary: result.summary,
        status: result.status === "executed" || result.status === "replayed" ? "PASS" :
          result.status === "uncertain" ? "UNCERTAIN" : result.status === "skipped" ? "SKIPPED" : "FAIL",
      })),
      ...agent.calls.map((call, index): NonNullable<AgentTurnResult["operations"]>[number] => ({
        id: `${hashString(request.key)}:${agent.results.length + index + 1}`,
        step: call.step, tool: call.tool, expected: call.args,
        summary: index === 0 && agent.pending ? agent.pending.preview : "",
        status: cancelled ? "CANCELLED" : agent.reply ? "SKIPPED" : "PENDING",
      })),
    ],
    pendingConfirmations: pending,
    clarifications: [],
    invalidate: [...new Set(succeeded.flatMap(e => e.invalidate))],
    task: {
      key: request.key, state,
      completed: agent.results.filter(result => result.status === "executed" || result.status === "replayed").length,
      pending: agent.calls.length,
      retryAfterMs: agent.pausedUntil ? Math.max(0, agent.pausedUntil - Date.now()) : undefined,
    },
  };
}

export async function runTaskWindow(
  request: TaskRequest,
  ctx: ToolContext,
  dependencies: Pick<AgentOrchestratorOptions, "chatFn" | "signal" | "maxDurationMs" | "verifiedHistory"> = {},
): Promise<AgentTurnResult> {
  const { expiresAt } = validateActionKey(request.key, ctx.userId, "chat");
  const table = env.BASEROW_CHAT_TASKS_TABLE_ID;
  const taskHash = hashString(request.key);
  const getTask = async () => {
    const [row] = await baserowGetAll<TaskRow>(table, {
      filter__task_hash__equal: taskHash,
      filter__user_id__equal: String(ctx.userId),
    });
    return row;
  };

  if (request.cancel) {
    // Cancel is serialized with creation. Active workers check this independent field
    // before each operation and never overwrite it when saving their checkpoint.
    let row = await getTask();
    if (!row) {
      try {
        await baserowCreate<TaskRow>(table, {
          user_id: ctx.userId, task_hash: taskHash, cancelled: true,
          expires_at: new Date(expiresAt).toISOString(),
          checkpoint: JSON.stringify({ messages: [], agent: newAgentCheckpoint() }),
        });
      } catch (error) {
        row = await getTask();
        if (!row) throw error;
      }
    }
    if (row) await baserowUpdate(table, row.id, { cancelled: true });
    const agent = row ? (JSON.parse(row.checkpoint) as TaskState).agent : newAgentCheckpoint();
    if (agent.pending) {
      await cancelPendingAction(agent.pending.confirmationToken, ctx).catch(error => {
        if (!(error instanceof IdempotencyError) || error.code !== "IN_PROGRESS") throw error;
      });
    }
    const result = summarize(request, agent, true);
    result.reply = "Cancellation recorded. Any operation already in flight may still finish. Completed operations are listed below.";
    return result;
  }

  try {
    return await withExclusiveReservation(ctx.userId, "chat_task_window", taskHash, async () => {
      let row = await getTask();
      if (!row) {
        if (!request.messages?.length) throw new ApiError(404, "TASK_NOT_FOUND", "Task was not found.");
        const state: TaskState = {
          messages: request.messages.map(({ role, content }) => ({ role, content })),
          screenContext: request.screenContext, agent: newAgentCheckpoint(), verifiedHistory: dependencies.verifiedHistory,
        };
        row = await baserowCreate<TaskRow>(table, {
          user_id: ctx.userId, task_hash: taskHash, cancelled: false,
          expires_at: new Date(expiresAt).toISOString(), checkpoint: JSON.stringify(state),
        });
      }
      const rowId = row.id;
      const state = JSON.parse(row.checkpoint) as TaskState;
      const { agent } = state;
      const report = () => request.onProgress?.(summarize(request, agent, false));
      report();
      const save = async () => { report(); await baserowUpdate(table, rowId, { checkpoint: JSON.stringify(state) }); };
      const isCancelled = async () => {
        const current = await baserowGet<TaskRow>(table, rowId);
        return !current || current.cancelled || Date.now() >= expiresAt;
      };
      if (row.cancelled || agent.reply) return summarize(request, agent, row.cancelled);

      if (agent.pending && request.confirmationToken) {
        if (agent.pending.confirmationToken !== request.confirmationToken) return summarize(request, agent, false);
        if (await isCancelled()) return summarize(request, agent, true);
        const confirmation = agent.pending;
        const id = `${taskHash}:${agent.results.length + 1}`;
        try {
          const result = await executeConfirmedAction(confirmation.confirmationToken, ctx);
          agent.executions.push(...result.toolExecutions.map(event => ({ ...event, executionId: id })));
          const outcome = result.toolExecutions[0];
          agent.results.push({
            id, tool: confirmation.toolName, step: agent.calls[0]?.step,
            status: outcome?.status || "failed", summary: result.reply, expected: confirmation.args,
            data: outcome?.resultingState || outcome?.updatedMovie,
          });
          if (!outcome || !["executed", "replayed"].includes(outcome.status)) agent.reply = result.reply;
        } catch (error) {
          if (!(error instanceof IdempotencyError) || error.code !== "IN_PROGRESS") throw error;
          agent.results.push({ id, tool: confirmation.toolName, status: "uncertain", summary: "Confirmation outcome could not be verified." });
          agent.reply = "The confirmation outcome could not be verified. Dependent operations were paused.";
        }
        agent.calls.shift();
        agent.pending = undefined;
        await save();
      }
      if (agent.pending || agent.reply || (agent.pausedUntil ?? 0) > Date.now()) return summarize(request, agent, false);
      await runAgentTurn({
        ctx, messages: state.messages, screenContext: state.screenContext, turnId: taskHash,
        ...dependencies, maxDurationMs: request.deadline ? remaining(request.deadline) : dependencies.maxDurationMs, verifiedHistory: state.verifiedHistory,
        checkpoint: agent, saveCheckpoint: save, isCancelled,
      });
      await save();
      return summarize(request, agent, await isCancelled());
    });
  } catch (error) {
    if (!(error instanceof IdempotencyError) || error.code !== "BUSY") throw error;
    const row = await getTask();
    const state = row ? (JSON.parse(row.checkpoint) as TaskState).agent : newAgentCheckpoint();
    const result = summarize(request, state, row?.cancelled ?? false);
    if (result.task && (result.task.state === "running" || request.confirmationToken)) {
      result.task.state = "running";
      result.task.retryAfterMs = 2000;
    }
    return result;
  }
}
