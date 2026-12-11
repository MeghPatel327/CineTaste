import type { PendingConfirmation, ToolMutationEvent } from "./toolTypes";

export interface ChatTurnMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  turnId?: string;
  toolExecutions?: ToolMutationEvent[];
  pendingConfirmations?: PendingConfirmation[];
  resolvedConfirmations?: Record<string, "confirmed" | "cancelled">;
}

export interface FailedTurnState {
  turnId: string;
  userMessageId: string;
  messagesSnapshot: ChatTurnMessage[];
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
