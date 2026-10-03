import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export class ConsentRequiredError extends Error {
  constructor() {
    super("noninteractive writes require --yes.");
  }
}
export class WriteCancelledError extends Error {}

/** Escape terminal controls, including bidi formatting, without altering the request. */
function safePreview(text: string): string {
  return Array.from(text, (char) => {
    const code = char.charCodeAt(0);
    const unsafe =
      code <= 31 ||
      (code >= 127 && code <= 159) ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f;
    return unsafe ? `\\u${code.toString(16).padStart(4, "0")}` : char;
  }).join("");
}

export interface WritePreview {
  method: string;
  path: string;
  workspaceId: string;
  payload?: unknown;
  idempotencyKey?: string;
}

/** No headers or credentials accepted here; preview must flush before any POST. */
export async function confirmSensitiveWrite(
  preview: WritePreview,
  yes: boolean,
  io: { input: Readable; output: Writable; isTTY: boolean; signal?: AbortSignal } = {
    input: process.stdin,
    output: process.stderr,
    isTTY: process.stdin.isTTY === true,
  },
): Promise<void> {
  const lines = [
    `${preview.method} ${preview.path}`,
    `Workspace: ${preview.workspaceId}`,
    ...(preview.idempotencyKey === undefined ? [] : [`Idempotency-Key: ${preview.idempotencyKey}`]),
    preview.payload === undefined ? "Body: none" : `Payload: ${JSON.stringify(preview.payload, null, 2)}`,
  ];
  const text = `${lines.map(safePreview).join("\n")}\n`;
  await new Promise<void>((resolve, reject) => io.output.write(text, (error) => (error ? reject(error) : resolve())));
  if (io.signal?.aborted) throw new WriteCancelledError();
  if (yes) return;
  if (!io.isTTY) throw new ConsentRequiredError();
  await new Promise<void>((resolve, reject) => {
    const reader = createInterface({ input: io.input, terminal: false });
    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      io.signal?.removeEventListener("abort", cancel);
      process.removeListener("SIGINT", cancel);
      reader.close();
      if (accepted) resolve();
      else reject(new WriteCancelledError());
    };
    const cancel = () => finish(false);
    reader.once("line", (line) => finish(!io.input.readableEnded && line.trim().toLowerCase() === "yes"));
    reader.once("close", cancel);
    reader.once("error", cancel);
    io.signal?.addEventListener("abort", cancel, { once: true });
    process.once("SIGINT", cancel);
    io.output.write("Send this write? Type yes or no: ");
    if (io.signal?.aborted) cancel();
  });
}
