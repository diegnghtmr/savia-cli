#!/usr/bin/env node
// A tiny stand-in for the Windows Credential Manager PowerShell script
// (src/credentials/windows-keychain-store.mts's SCRIPT), used only by
// test/credentials/windows-keychain-store.test.mjs. It never runs any
// actual PowerShell or touches a real Windows Credential Manager -- it
// implements the exact exit-status contract that script commits to
// (SAVIA_CRED_ACTION/SAVIA_CRED_ACCOUNT env vars, secret on stdin for
// `set`, secret on stdout for `get`), so the TS backend can be exercised on
// Linux exactly as it would run against `powershell.exe`/`pwsh`.
//
// Exit convention (mirrors the real script):
//   set:    0 success, 1 a genuine failure (CredWrite failed)
//   get:    0 success (secret on stdout), 1 "no matching credential"
//           (silent), 2 a genuine failure (stderr message)
//   delete: 0 success (removed or nothing matched), 1 a genuine failure
//           (stderr message)
//
// FAKE_PWSH_FAIL, a comma-separated list of action names, forces that
// action down its genuine-failure branch regardless of state.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const logPath = process.env.FAKE_PWSH_LOG;
const statePath = process.env.FAKE_PWSH_STATE;
const action = process.env.SAVIA_CRED_ACTION;
const account = process.env.SAVIA_CRED_ACCOUNT;
const failingActions = new Set((process.env.FAKE_PWSH_FAIL ?? "").split(",").filter(Boolean));

function readState() {
  if (!existsSync(statePath)) return {};
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function writeState(state) {
  writeFileSync(statePath, JSON.stringify(state));
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function fail(status, message) {
  process.stderr.write(`${message}\n`);
  process.exit(status);
}

const stdin = action === "set" ? readStdin() : "";
if (logPath !== undefined) appendFileSync(logPath, `${JSON.stringify({ argv: process.argv.slice(2), stdin })}\n`);

const state = readState();

if (action === "set") {
  if (failingActions.has("set")) fail(1, "simulated CredWrite failure");
  state[account] = stdin;
  writeState(state);
  process.exit(0);
} else if (action === "get") {
  if (failingActions.has("get")) fail(2, "simulated CredRead failure");
  const secret = state[account];
  if (secret === undefined) process.exit(1); // no matching credential: silent, empty stderr
  process.stdout.write(secret);
  process.exit(0);
} else if (action === "delete") {
  if (failingActions.has("delete")) fail(1, "simulated CredDelete failure");
  // Matches the real script: removing an absent credential is still success.
  delete state[account];
  writeState(state);
  process.exit(0);
} else {
  fail(1, `unknown action: ${action}`);
}
