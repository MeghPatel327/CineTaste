import type { AgentTurnResult, PendingConfirmation, ToolMutationEvent } from "./toolTypes";

export interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  turnId?: string;
  taskKey?: string;
  toolExecutions?: ToolMutationEvent[];
  pendingConfirmations?: PendingConfirmation[];
  operationReport?: AgentTurnResult["operations"];
  resolvedConfirmations?: Record<string, "confirmed" | "cancelled">;
}

export interface FailedTurnState {
  turnId: string;
  userMessageId: string;
  messagesSnapshot: ChatTurnMessage[];
  confirmationToken?: string;
  cancelTask?: boolean;
}

export function createUserTurn(
  existingMessages: ChatTurnMessage[],
  rawContent: string,
  generateId: () => string = () => crypto.randomUUID()
): { turnId: string; userMessage: ChatTurnMessage; nextMessages: ChatTurnMessage[] } {
  const turnId = generateId();
  const userMessage: ChatTurnMessage = {
    id: generateId(),
    role: "user",
    content: rawContent,
    timestamp: Date.now(),
    turnId,
  };
  return {
    turnId,
    userMessage,
    nextMessages: [...existingMessages, userMessage],
  };
}

export function prepareRetryTurn(failedTurn: FailedTurnState | null): {
  turnId: string;
  messagesToSend: ChatTurnMessage[];
} | null {
  if (!failedTurn || failedTurn.messagesSnapshot.length === 0) return null;
  return {
    turnId: failedTurn.turnId,
    messagesToSend: failedTurn.messagesSnapshot,
  };
}

/** An assistant report may contain the same operation wording as its badges. */
export function getVisibleToolBadges(
  replyText: string,
  toolExecutions: ToolMutationEvent[] = [],
): ToolMutationEvent[] {
  const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const reply = normalize(replyText);
  const seen = new Set<string>();
  return toolExecutions.filter(event => {
    if (event.executionId && seen.has(event.executionId)) return false;
    if (event.executionId) seen.add(event.executionId);
    if (event.status === "failed" || event.status === "uncertain") return true;
    const summary = normalize(event.summary);
    const title = normalize(event.entityTitle || "");
    if (summary && reply.includes(summary)) return false;
    return toolExecutions.length !== 1 || !title || !reply.includes(title);
  });
}
