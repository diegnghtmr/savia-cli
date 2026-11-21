import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, isAbsolute, parse, sep } from "node:path";

// Owner-selected client FILE-byte policy, not a backend or multipart limit.
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export class UploadInputError extends Error {
  constructor() {
    super("upload file must be readable, regular, without symlinks, and within the 20 MiB file limit.");
    this.name = "UploadInputError";
  }
}

/** Inspect lexical components before normalization can hide a symlink behind '..'. */
async function inspectComponents(path: string): Promise<void> {
  const absolute = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
  const root = parse(absolute).root;
  let current = root;
  for (const component of absolute.slice(root.length).split(sep)) {
    if (component.length === 0) continue;
    current = `${current}${current.endsWith(sep) ? "" : sep}${component}`;
    if ((await lstat(current)).isSymbolicLink()) throw new UploadInputError();
  }
  if (!(await lstat(absolute)).isFile()) throw new UploadInputError();
}

/** Capture once before consent; later pathname changes cannot trigger a reread. */
export async function captureUploadInput(
  path: string,
): Promise<{ bytes: Uint8Array; fileName: string; byteLength: number }> {
  try {
    if (
      path.length === 0 ||
      path === "-" ||
      typeof constants.O_NOFOLLOW !== "number" ||
      constants.O_NOFOLLOW === 0 ||
      typeof constants.O_NONBLOCK !== "number" ||
      constants.O_NONBLOCK === 0
    )
      throw new UploadInputError();
    // These checks do not eliminate concurrent ancestor replacement races.
    await inspectComponents(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw new UploadInputError();
      const chunks: Buffer[] = [];
      let byteLength = 0;
      while (byteLength <= MAX_FILE_BYTES) {
        const chunk = Buffer.alloc(Math.min(64 * 1024, MAX_FILE_BYTES + 1 - byteLength));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
        if (bytesRead === 0) break;
        byteLength += bytesRead;
        if (byteLength > MAX_FILE_BYTES) throw new UploadInputError();
        chunks.push(chunk.subarray(0, bytesRead));
      }
      return { bytes: Buffer.concat(chunks, byteLength), fileName: basename(path), byteLength };
    } finally {
      await file.close();
    }
  } catch {
    // Never expose filesystem errors, paths, basenames, or captured content.
    throw new UploadInputError();
  }
}
