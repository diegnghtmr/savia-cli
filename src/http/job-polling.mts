export interface PollResourceOptions<T> {
  initial: T;
  get: (options: { signal: AbortSignal; timeoutMs: number }) => Promise<T>;
  classify: (resource: T) => "pending" | "terminal";
  intervalMs: number;
  timeoutMs: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  scheduleDeadline?: (ms: number, expire: () => void) => () => void;
}

export type PollResourceResult<T> =
  | { reason: "terminal" | "timeout" | "aborted"; resource: T }
  | { reason: "error"; resource: T; error: unknown };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const cancel = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function scheduleDeadline(ms: number, expire: () => void): () => void {
  const timer = setTimeout(expire, ms);
  return () => clearTimeout(timer);
}

/** Sequential polling only: get validates resources and honors its cancellation signal. */
export async function pollResourceStatus<T>(options: PollResourceOptions<T>): Promise<PollResourceResult<T>> {
  let resource = options.initial;
  const now = options.now ?? (() => performance.now());
  const sleeper = options.sleep ?? sleep;
  const scheduler = options.scheduleDeadline ?? scheduleDeadline;
  const controller = new AbortController();
  let stopped: "timeout" | "aborted" | undefined;
  let disposeDeadline: (() => void) | undefined;
  const stop = (reason: "timeout" | "aborted") => {
    if (stopped !== undefined) return;
    stopped = reason;
    controller.abort();
  };
  const cancel = () => stop("aborted");
  const deadline = now() + options.timeoutMs;
  const remaining = () => deadline - now();
  const stopReason = (): "timeout" | "aborted" | undefined => {
    if (options.signal?.aborted) cancel();
    if (stopped === undefined && remaining() <= 0) stop("timeout");
    return stopped;
  };
  try {
    if (options.classify(resource) === "terminal") return { reason: "terminal", resource };
    const initialStop = stopReason();
    if (initialStop !== undefined) return { reason: initialStop, resource };
    options.signal?.addEventListener("abort", cancel, { once: true });
    disposeDeadline = scheduler(Math.max(0, remaining()), () => stop("timeout"));
    while (true) {
      let reason = stopReason();
      if (reason !== undefined) return { reason, resource };
      await sleeper(Math.min(options.intervalMs, remaining()), controller.signal);
      reason = stopReason();
      if (reason !== undefined) return { reason, resource };
      const budget = remaining();
      if (budget <= 0) {
        stop("timeout");
        return { reason: "timeout", resource };
      }
      resource = await options.get({ signal: controller.signal, timeoutMs: budget });
      reason = stopReason();
      if (reason !== undefined) return { reason, resource };
      if (options.classify(resource) === "terminal") return { reason: "terminal", resource };
    }
  } catch (error) {
    const reason = stopReason();
    return reason === undefined ? { reason: "error", resource, error } : { reason, resource };
  } finally {
    disposeDeadline?.();
    options.signal?.removeEventListener("abort", cancel);
  }
}
