#!/usr/bin/env node
import type { CommandResult } from "./command-result.mjs";
import { runApiPing } from "./commands/api-ping.mjs";
import { getVersion } from "./version.mjs";

const help =
  "Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n  savia api ping\n\nCommands:\n  doctor    Show local runtime diagnostics.\n  api ping  Check API connectivity (GET /health).\n";
const invalid = "Error: invalid invocation.\nRun 'savia --help' for usage.\n";

function ok(stdout: string): CommandResult {
  return { stdout, stderr: "", exitCode: 0 };
}

async function dispatch(): Promise<CommandResult | undefined> {
  const args = process.argv.slice(2);
  if (args.length === 1) {
    switch (args[0]) {
      case "--help":
        return ok(help);
      case "--version":
        return ok(`savia ${getVersion()}\n`);
      case "doctor":
        return ok(
          `node: ${process.version}\nplatform: ${process.platform}\narch: ${process.arch}\nnetwork: disabled\n`,
        );
      default:
        return undefined;
    }
  }
  if (args.length === 2 && args[0] === "api" && args[1] === "ping") return runApiPing();
  return undefined;
}

try {
  const result = await dispatch();
  if (result === undefined) {
    process.stderr.write(invalid);
    process.exitCode = 2;
  } else {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  }
} catch {
  process.stderr.write("Error: internal failure.\n");
  process.exitCode = 1;
}
