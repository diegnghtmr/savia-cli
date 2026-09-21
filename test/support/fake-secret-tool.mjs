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
//
// FAKE_SECRET_TOOL_FAIL, when set to a comma-separated list of command
// names ("lookup", "store", "clear"), makes that command simulate a real
// secret-tool failure (locked keyring, no D-Bus session, ...): a non-zero
// exit status with a non-empty stderr message. This is deliberately
// distinct from `lookup`'s and `clear`'s normal "no matching item" outcome
// (also a non-zero exit, but with empty stderr), which is what lets the
// real backend tell the two apart.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const logPath = process.env.FAKE_SECRET_TOOL_LOG;
const statePath = process.env.FAKE_SECRET_TOOL_STATE;
const failingCommands = new Set((process.env.FAKE_SECRET_TOOL_FAIL ?? "").split(",").filter(Boolean));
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

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (command === "store") {
  if (failingCommands.has("store")) fail("simulated secret-tool failure: keyring is locked");
  state[account] = stdin;
  writeState(state);
  process.exit(0);
} else if (command === "lookup") {
  if (failingCommands.has("lookup")) fail("simulated secret-tool failure: keyring is locked");
  const secret = state[account];
  if (secret === undefined) process.exit(1); // no matching item: silent, empty stderr
  process.stdout.write(secret);
  process.exit(0);
} else if (command === "clear") {
  if (failingCommands.has("clear")) fail("simulated secret-tool failure: keyring is locked");
  // Real secret-tool exits 0 for `clear` whether or not a matching item
  // existed -- removing an absent item is not itself an error.
  delete state[account];
  writeState(state);
  process.exit(0);
} else {
  process.exit(1);
}
