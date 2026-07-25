import dns from "node:dns";
import dgram from "node:dgram";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { writeFileSync } from "node:fs";

const hits = [];
const block = (name) => () => {
  hits.push(name);
  throw new Error(`network blocked: ${name}`);
};
globalThis.fetch = block("fetch");
if ("WebSocket" in globalThis) globalThis.WebSocket = block("WebSocket");
for (const [name, module, keys] of [
  ["http", http, ["request", "get"]],
  ["https", https, ["request", "get"]],
  ["net", net, ["connect", "createConnection"]],
  ["tls", tls, ["connect"]],
  ["dns", dns, ["lookup", "resolve"]],
  ["dgram", dgram, ["createSocket"]],
])
  for (const key of keys) module[key] = block(`${name}.${key}`);
const undici = process.getBuiltinModule?.("undici");
if (undici)
  for (const key of ["fetch", "request", "stream", "pipeline", "connect"])
    if (key in undici) undici[key] = block(`undici.${key}`);
process.on("exit", () => {
  if (process.env.SAVIA_SENTINEL_LOG) writeFileSync(process.env.SAVIA_SENTINEL_LOG, JSON.stringify(hits));
});
