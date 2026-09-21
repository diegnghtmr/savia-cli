#!/usr/bin/env node
// A tiny stand-in for GNOME libsecret's `secret-tool`, used only by
// test/credentials/keychain-store.test.mjs to prove the real Linux
// keychain backend (src/credentials/linux-keychain-store.mts) never puts a
// secret in argv. It records every invocation's argv and full stdin to
// FAKE_SECRET_TOOL_LOG (newline-delimited JSON, one line per call), and
// persists "stored" secrets, keyed by the `account <value>` pair in argv,
// to a JSON file at FAKE_SECRET_TOOL_STATE so `store` -> `lookup` ->
// `clear` round-trips across separate process invocations, exactly like
// the real secret-tool talking to a running keyring daemon.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const logPath = process.env.FAKE_SECRET_TOOL_LOG;
const statePath = process.env.FAKE_SECRET_TOOL_STATE;
const args = process.argv.slice(2);

function readState() {
  if (!existsSync(statePath)) return {};
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function writeState(state) {
  writeFileSync(statePath, JSON.stringify(state));
}

function accountFromArgs() {
  const index = args.indexOf("account");
  return index === -1 ? undefined : args[index + 1];
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

const stdin = readStdin();
appendFileSync(logPath, `${JSON.stringify({ argv: args, stdin })}\n`);

const command = args[0];
const account = accountFromArgs();
const state = readState();

if (command === "store") {
  state[account] = stdin;
  writeState(state);
  process.exit(0);
} else if (command === "lookup") {
  const secret = state[account];
  if (secret === undefined) process.exit(1);
  process.stdout.write(secret);
  process.exit(0);
} else if (command === "clear") {
  const existed = account in state;
  delete state[account];
  writeState(state);
  process.exit(existed ? 0 : 1);
} else {
  process.exit(1);
}
