#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const help =
  "Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n\nCommands:\n  doctor  Show local runtime diagnostics.\n";
const invalid = "Error: invalid invocation.\nRun 'savia --help' for usage.\n";

function version(): string {
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
    version: string;
  };
  return `savia ${manifest.version}\n`;
}

function output(): string | undefined {
  if (process.argv.length !== 3) return undefined;
  switch (process.argv[2]) {
    case "--help":
      return help;
    case "--version":
      return version();
    case "doctor":
      return `node: ${process.version}\nplatform: ${process.platform}\narch: ${process.arch}\nnetwork: disabled\n`;
    default:
      return undefined;
  }
}

try {
  const result = output();
  if (result === undefined) {
    process.stderr.write(invalid);
    process.exitCode = 2;
  } else process.stdout.write(result);
} catch {
  process.stderr.write("Error: internal failure.\n");
  process.exitCode = 1;
}
