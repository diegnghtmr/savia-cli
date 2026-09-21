import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface PackageManifest {
  version: string;
}

/** Reads this package's own version from its published package.json. */
export function getVersion(): string {
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
  ) as PackageManifest;
  return manifest.version;
}
