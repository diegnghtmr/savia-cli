import { spawn } from "node:child_process";

export interface RunProcessOptions {
  env?: NodeJS.ProcessEnv;
  /** Written to the child's stdin and then closed. Never logged or echoed by any caller. */
  stdin?: string;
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

/**
 * Runs `command` with `args` as an argv array -- never through a shell, so
 * nothing in `args` (including an API base URL account key) is ever
 * re-interpreted as shell syntax. A secret is passed only via `options.stdin`,
 * never appended to `args`, so it never appears in this process's or the
 * child's argv (and therefore never in `ps` output). Used by every OS
 * keychain backend (D4).
 */
export function runProcess(
  command: string,
  args: readonly string[],
  options: RunProcessOptions = {},
): Promise<RunProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: options.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(new CommandNotFoundError(command));
        return;
      }
      reject(error);
    });
    child.once("close", (status) => resolve({ status: status ?? 1, stdout, stderr }));
    if (options.stdin !== undefined) child.stdin.write(options.stdin);
    child.stdin.end();
  });
}
