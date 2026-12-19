export const CHAT_MS = 90_000;
export const TRANSPORT_GRACE_MS = 5_000;
export const TIMEOUT_MESSAGE = "The AI request exceeded the 90-second limit. Retry to resume saved progress.";

export function remaining(deadline: number, now = Date.now()) {
  const ms = Math.min(CHAT_MS, deadline - now);
  if (ms <= 0) throw new DOMException(TIMEOUT_MESSAGE, "TimeoutError");
  return ms;
}

export function pause(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", stop, { once: true });
  });
}
