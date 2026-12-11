import type { ScreenContextData } from "@/lib/screenContext";
import {
  runAgentTurn,
  executeConfirmedAction,
  cancelPendingAction,
  type ChatMessageInput,
} from "./agentOrchestrator";
import type { AgentTurnResult, ToolContext } from "./toolTypes";

export type { ChatMessageInput };

export interface ChatServiceOptions {
  userId?: number;
  username: string;
  role?: string;
  messages: ChatMessageInput[];
  screenContext?: ScreenContextData;
  turnId?: string;
  signal?: AbortSignal;
}

export async function runCineTasteAgent(options: ChatServiceOptions): Promise<AgentTurnResult> {
  const ctx: ToolContext = {
    userId: options.userId ?? 0,
    username: options.username,
    role: options.role ?? "user",
  };
  return runAgentTurn({
    ctx,
    messages: options.messages,
    screenContext: options.screenContext,
    turnId: options.turnId,
    signal: options.signal,
  });
}

export async function confirmCineTasteAction(
  confirmationToken: string,
  ctx: ToolContext
): Promise<AgentTurnResult> {
  return executeConfirmedAction(confirmationToken, ctx);
}

export async function cancelCineTasteAction(
  confirmationToken: string,
  ctx: ToolContext
): Promise<{ cancelled: boolean; message: string }> {
  return cancelPendingAction(confirmationToken, ctx);
}

/**
 * Backwards-compatible wrapper returning just the reply string.
 */
export async function runCineTasteChat(options: ChatServiceOptions): Promise<string> {
  const result = await runCineTasteAgent(options);
  return result.reply;
}
