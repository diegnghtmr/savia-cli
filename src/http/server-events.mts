interface ServerEvent {
  event: string;
  data: string;
}

/** Decode UTF-8 SSE without losing partial lines or multi-line data between chunks. */
export async function* readServerEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const lineEnd = /\r\n|[\r\n]/g;
  let buffer = "";
  let event = "";
  let data: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let start = 0;
      lineEnd.lastIndex = 0;
      for (let match = lineEnd.exec(buffer); match !== null; match = lineEnd.exec(buffer)) {
        // A final CR could be the first half of a CRLF split over two chunks.
        if (!done && match[0] === "\r" && lineEnd.lastIndex === buffer.length) break;
        const line = buffer.slice(start, match.index);
        start = lineEnd.lastIndex;
        if (line === "") {
          if (data.length > 0) yield { event, data: data.join("\n") };
          event = "";
          data = [];
          continue;
        }
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const content = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event = content;
        if (field === "data") data.push(content);
      }
      if (done) return;
      buffer = buffer.slice(start);
    }
  } finally {
    // Stop reading if the caller stops on an error event.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
