import dns from "node:dns";
import dgram from "node:dgram";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { writeFileSync } from "node:fs";

const hits = [];

// T1 (savia-cli HTTP client foundation): the CLI now legitimately calls the
// Savia API over loopback in tests (an in-process fake API on 127.0.0.1), and
// will call the real API over the public internet at runtime. This sentinel
// stays a hard block for every non-loopback destination -- it only carves out
// an exception for 127.0.0.1 / ::1 / localhost, so a regression that points
// production code at a non-loopback host during a test run still fails loudly.
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

function isLoopbackHostname(hostname) {
  return typeof hostname === "string" && LOOPBACK_HOSTNAMES.has(hostname);
}

function hostnameFromUrlLike(value) {
  try {
    if (typeof value === "string") return new URL(value).hostname;
    if (value instanceof URL) return value.hostname;
    if (value && typeof value === "object" && typeof value.url === "string") return new URL(value.url).hostname;
  } catch {
    return undefined;
  }
  return undefined;
}

function hostnameFromRequestArgs(args) {
  const [first, second] = args;
  if (typeof first === "string" || first instanceof URL) return hostnameFromUrlLike(first);
  if (first && typeof first === "object") return first.hostname ?? first.host?.split(":")[0];
  if (typeof first === "number") return typeof second === "string" ? second : "localhost";
  return undefined;
}

function guard(name, original, extractHostname) {
  return (...args) => {
    const hostname = extractHostname(args);
    if (isLoopbackHostname(hostname)) {
      hits.push(`${name}:allowed:${hostname}`);
      return original.apply(undefined, args);
    }
    hits.push(name);
    throw new Error(`network blocked: ${name}`);
  };
}

const originalFetch = globalThis.fetch;
globalThis.fetch = guard("fetch", originalFetch, ([input]) => hostnameFromUrlLike(input));

// WebSocket is never part of the fetch-only HTTP client (D7); it stays fully
// blocked regardless of host, since the CLI has no legitimate loopback use
// for it yet.
if ("WebSocket" in globalThis) {
  const block = (name) => () => {
    hits.push(name);
    throw new Error(`network blocked: ${name}`);
  };
  globalThis.WebSocket = block("WebSocket");
}

for (const [name, module, keys] of [
  ["http", http, ["request", "get"]],
  ["https", https, ["request", "get"]],
]) {
  for (const key of keys) module[key] = guard(`${name}.${key}`, module[key], hostnameFromRequestArgs);
}
for (const key of ["connect", "createConnection"]) net[key] = guard(`net.${key}`, net[key], hostnameFromRequestArgs);
tls.connect = guard("tls.connect", tls.connect, hostnameFromRequestArgs);
for (const key of ["lookup", "resolve"]) dns[key] = guard(`dns.${key}`, dns[key], ([hostname]) => hostname);

// dgram sockets take no host at creation time, so there is nothing to carve a
// loopback exception out of; it stays unconditionally blocked.
const blockDgram = (name) => () => {
  hits.push(name);
  throw new Error(`network blocked: ${name}`);
};
dgram.createSocket = blockDgram("dgram.createSocket");

process.on("exit", () => {
  if (process.env.SAVIA_SENTINEL_LOG) writeFileSync(process.env.SAVIA_SENTINEL_LOG, JSON.stringify(hits));
});
