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

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const requestSchema = z.object({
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
  try {
    const session = await getSession();
    if (!session?.username || !session.userId) {
      return Response.json({ error: "Sign in to chat with CineTaste AI." }, { status: 401 });
    }
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Invalid chat request." }, { status: 400 });
    const { messages, taskKey, confirmationToken, cancelTask, screenContext } = parsed.data;
    const ctx = { userId: session.userId, username: session.username, role: session.role };
    const events = (messages || []).flatMap(message => message.toolExecutions || []).slice(-40) as ToolMutationEvent[];
    const verifiedHistory = events.filter(event => verifyMutation(event, session.userId));
    const input = messages?.map(({ role, content }) => ({ role, content }));
    if (!taskKey || !env.BASEROW_CHAT_TASKS_TABLE_ID) {
      if (!input?.length || confirmationToken || cancelTask) {
        return Response.json({ error: "No active task is available for this request." }, { status: 400 });
      }
      const result = await runAgentTurn({
        ctx, messages: input, screenContext: screenContext as ScreenContextData | undefined,
        signal: request.signal, verifiedHistory, readOnly: true,
      });
      return Response.json(result);
    }
    const result: AgentTurnResult = await runTaskWindow({
      key: taskKey, messages: input, screenContext: screenContext as ScreenContextData | undefined,
      confirmationToken, cancel: cancelTask,
    }, ctx, { verifiedHistory });
    result.toolExecutions = result.toolExecutions.map(event => signMutation(event, session.userId));
    return Response.json(result);
  } catch (error) {
    if (error instanceof GeminiTimeoutError) {
      return Response.json({ error: "CineTaste AI took too long to respond." }, { status: 504 });
    }
    if (error instanceof GeminiProviderError) {
      return Response.json({ error: "The AI provider is temporarily unavailable." }, { status: error.statusCode === 429 ? 429 : 502 });
    }
    return handleApiError(error);
  }
}
