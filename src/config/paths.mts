import { homedir } from "node:os";
import { join } from "node:path";

export interface ConfigPathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

/**
 * Resolves the directory that holds config.json.
 *
 * Precedence: `SAVIA_CONFIG_DIR` (an override that names the config
 * directory itself, not a parent to nest "savia" under -- this is what
 * keeps every test hermetic, since it never touches the real home
 * directory) > `XDG_CONFIG_HOME`/`.config` on Linux and macOS >
 * `%APPDATA%` on Windows.
 */
export function resolveConfigDir(options: ConfigPathOptions = {}): string {
  const env = options.env ?? process.env;

  const override = env.SAVIA_CONFIG_DIR;
  if (override !== undefined && override.length > 0) return override;

  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    const home = options.home ?? homedir();
    const appData = env.APPDATA && env.APPDATA.length > 0 ? env.APPDATA : join(home, "AppData", "Roaming");
    return join(appData, "savia");
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME;
  const home = options.home ?? homedir();
  const base = xdgConfigHome && xdgConfigHome.length > 0 ? xdgConfigHome : join(home, ".config");
  return join(base, "savia");
}

export function resolveConfigPath(options: ConfigPathOptions = {}): string {
  return join(resolveConfigDir(options), "config.json");
}
