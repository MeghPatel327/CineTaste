import { z } from "zod";
import { getSession } from "@/lib/session";
import { handleApiError } from "@/lib/apiResponse";
import { env } from "@/lib/env";
import { runAgentTurn } from "@/features/chat/agentOrchestrator";
import { runTaskWindow } from "@/features/chat/chatTaskService";
import { signMutation, verifyMutation } from "@/features/chat/mutationHistory";
import type { AgentTurnResult, ToolMutationEvent } from "@/features/chat/toolTypes";
import { GeminiTimeoutError, GeminiProviderError } from "@/lib/gemini";
import type { ScreenContextData } from "@/lib/screenContext";

import { CHAT_MS, remaining, TIMEOUT_MESSAGE } from "@/features/chat/deadline";
import { withBaserowDeadline } from "@/lib/baserow";

export const maxDuration = 100;
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  budgetMs: z.number().int().positive().max(CHAT_MS).optional(),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    toolExecutions: z.array(z.unknown()).optional(),
  })).max(14).optional(),
  taskKey: z.string().max(160).optional(),
  confirmationToken: z.string().optional(),
  cancelTask: z.boolean().optional(),
  screenContext: z.unknown().optional(),
});

export async function POST(request: Request) {
  const started = Date.now();
  let progress: AgentTurnResult | undefined;
  let timeout: AbortSignal | undefined;
  try {
    const session = await getSession();
    if (!session?.username || !session.userId) {
      return Response.json({ error: "Sign in to chat with CineTaste AI." }, { status: 401 });
    }
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Invalid chat request." }, { status: 400 });
    const { messages, taskKey, confirmationToken, cancelTask, screenContext } = parsed.data;
    const deadline = started + (parsed.data.budgetMs ?? CHAT_MS);
    timeout = AbortSignal.timeout(remaining(deadline));
    const signal = AbortSignal.any([timeout, request.signal]);
    const ctx = { signal, userId: session.userId, username: session.username, role: session.role };
    const events = (messages || []).flatMap(message => message.toolExecutions || []).slice(-40) as ToolMutationEvent[];
    const verifiedHistory = events.filter(event => verifyMutation(event, session.userId));
    const input = messages?.map(({ role, content }) => ({ role, content }));
    if (!taskKey || !env.BASEROW_CHAT_TASKS_TABLE_ID) {
      if (!input?.length || confirmationToken || cancelTask) {
        return Response.json({ error: "No active task is available for this request." }, { status: 400 });
      }
      const result = await withBaserowDeadline(signal, () => runAgentTurn({
        ctx, messages: input, screenContext: screenContext as ScreenContextData | undefined,
        signal, maxDurationMs: remaining(deadline), verifiedHistory, readOnly: true,
      }));
      signal.throwIfAborted();
      return Response.json(result);
    }
    const result: AgentTurnResult = await withBaserowDeadline(signal, () => runTaskWindow({
      deadline, onProgress: data => { progress = { ...data, toolExecutions: data.toolExecutions.map(event => signMutation(event, ctx.userId)) }; },
      key: taskKey, messages: input, screenContext: screenContext as ScreenContextData | undefined,
      confirmationToken, cancel: cancelTask,
    }, ctx, { verifiedHistory, signal }));
    signal.throwIfAborted();
    result.toolExecutions = result.toolExecutions.map(event => signMutation(event, session.userId));
    return Response.json(result);
  } catch (error) {
    if (timeout?.aborted || error instanceof GeminiTimeoutError || (error instanceof Error && error.name === "TimeoutError")) {
      return Response.json({ error: TIMEOUT_MESSAGE, expired: true, progress }, { status: 504 });
    }
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof GeminiProviderError) {
      return Response.json({ error: "The AI provider is temporarily unavailable." }, { status: error.statusCode === 429 ? 429 : error.statusCode < 500 ? 422 : 502 });
    }
    return handleApiError(error);
  }
}
