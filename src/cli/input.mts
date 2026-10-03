import { constants } from "node:fs";
import { open } from "node:fs/promises";

export class InputError extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read at most 64 KiB plus one overflow byte; never echo path or file content. */
export async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  try {
    // Nonblocking open avoids waiting on a FIFO before the regular-file check.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 65_536) throw new InputError();
      const buffer = Buffer.alloc(65_537);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size > 65_536) throw new InputError();
      const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
      if (!isRecord(value)) throw new InputError();
      return value;
    } finally {
      await file.close();
    }
  } catch {
    throw new InputError("--input must be a readable regular file containing a JSON object of at most 64 KiB.");
  }
}
