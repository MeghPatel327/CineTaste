import { CHAT_MS, TRANSPORT_GRACE_MS, pause, remaining } from "./deadline";
import type { AgentTurnResult } from "./toolTypes";

/** Owned by the authenticated chat session, independent of the mounted view. */
export class ChatRequest {
  readonly controller = new AbortController();
  readonly started = Date.now();
  readonly deadline: number;
  readonly signal: AbortSignal;

  constructor(duration = CHAT_MS) {
    this.deadline = this.started + duration;
    this.signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(duration + TRANSPORT_GRACE_MS),
    ]);
  }

  now() { return Date.now(); }

  async send(body: object, sync: (data: AgentTurnResult) => void): Promise<AgentTurnResult> {
    const { signal, deadline } = this;
    signal.throwIfAborted();
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({ ...body, budgetMs: remaining(deadline) }),
        });
        if (response.ok) return await response.json();
        const data = await response.json().catch(() => ({}));
        if (data.progress) sync(data.progress);
        if (data.expired || ![502, 503, 504].includes(response.status) || attempt >= 2) {
          throw new Error(data.error || data.message || "CineTaste AI could not complete the request.");
        }
      } catch (error) {
        const retryable = error instanceof TypeError;
        if (signal.aborted || !retryable || attempt >= 2) throw error;
      }
      await pause(Math.min(remaining(deadline), 1000 * 2 ** attempt), signal);
    }
  }
}
