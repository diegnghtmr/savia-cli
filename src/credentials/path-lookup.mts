import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";

/**
 * Checks whether an executable named `command` exists in any directory
 * listed on `env.PATH`, used to auto-detect an OS keychain tool
 * (secret-tool on Linux, PowerShell on Windows) without ever invoking it.
 * Does not resolve Windows' PATHEXT extensions (`.exe`, `.cmd`, ...) --
 * this CLI only ever probes for tools it also spawns by bare name, and the
 * Windows path is untestable in CI regardless, since this repository's CI
 * runs on Linux only.
 */
export async function commandExistsOnPath(command: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const path = env.PATH ?? env.Path ?? "";
  for (const dir of path.split(delimiter)) {
    if (dir.length === 0) continue;
    try {
      await access(join(dir, command), constants.X_OK);
      return true;
    } catch {
      // Not in this directory; keep looking.
    }
  }
  return false;
}
