import { spawn } from "node:child_process";

/**
 * Default child timeout (item 6): long enough for a real OS keychain
 * round trip (secret-tool talking to a keyring daemon over D-Bus, or the
 * Windows PowerShell script's P/Invoke calls), short enough that a child
 * stuck waiting on something that will never arrive -- a locked-keyring
 * unlock prompt with no one to answer it, for example -- cannot block a CLI
 * invocation forever.
 */
export const DEFAULT_PROCESS_TIMEOUT_MS = 10_000;

export interface RunProcessOptions {
  env?: NodeJS.ProcessEnv;
  /** Written to the child's stdin and then closed. Never logged or echoed by any caller. */
  stdin?: string;
  /** Milliseconds before the child is killed and the promise rejects with ProcessTimeoutError. Defaults to DEFAULT_PROCESS_TIMEOUT_MS. */
  timeoutMs?: number;
}

export interface RunProcessResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** The named command could not be found (it is not on PATH). */
export class CommandNotFoundError extends Error {
  constructor(command: string) {
    super(`${command} not found`);
    this.name = "CommandNotFoundError";
  }
}

/** `command` did not exit within its timeout and was killed. */
export class ProcessTimeoutError extends Error {
  constructor(command: string, timeoutMs: number) {
    super(`${command} timed out after ${timeoutMs}ms`);
    this.name = "ProcessTimeoutError";
  }
}

/**
 * Runs `command` with `args` as an argv array -- never through a shell, so
 * nothing in `args` (including an API base URL account key) is ever
 * re-interpreted as shell syntax. A secret is passed only via `options.stdin`,
 * never appended to `args`, so it never appears in this process's or the
 * child's argv (and therefore never in `ps` output). Used by every OS
 * keychain backend (D4).
 *
 * Settles exactly once: whichever of "closed", "spawn/runtime error",
 * "timed out", or "stdin write failed (e.g. EPIPE, when the child closed its
 * end early)" happens first wins, and every later one of those is ignored
 * rather than causing a duplicate settle or an unhandled 'error' event.
 */
export function runProcess(
  command: string,
  args: readonly string[],
  options: RunProcessOptions = {},
): Promise<RunProcessResult> {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS;
    const child = spawn(command, args, { env: options.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new ProcessTimeoutError(command, timeoutMs));
    }, timeoutMs);

    function settleReject(error: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    }

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    // Without this listener, a write failure (EPIPE when the child closed
    // its stdin early, e.g. it exited before reading it) throws as an
    // unhandled 'error' event on the stream and crashes this process
    // instead of rejecting the promise like every other failure here.
    child.stdin.on("error", (error) => settleReject(error));
    child.once("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        settleReject(new CommandNotFoundError(command));
        return;
      }
      settleReject(error);
    });
    child.once("close", (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: status ?? 1, stdout, stderr });
    });
    if (options.stdin !== undefined) child.stdin.write(options.stdin);
    child.stdin.end();
  });
}
