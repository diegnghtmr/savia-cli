// D5's cursor pagination helper, shared by every list operation (contract
// `components/parameters/Cursor` + `components/schemas/PageInfo`):
// `--cursor <c>` fetches exactly one page starting there; `--all` follows
// `pageInfo.nextCursor` until `hasNextPage` is false, capped at MAX_PAGES so
// a server that never converges (a bug, or an infinite/cyclical cursor)
// cannot hang the CLI forever; `--limit` is passed straight through to
// `fetchPage` untouched (the caller validates/converts it, since only it
// knows whether the operation even accepts one).

export interface PageInfo {
  nextCursor: string | null;
  hasNextPage: boolean;
}

export interface Page<T> {
  items: readonly T[];
  pageInfo: PageInfo;
}

export interface FetchPageOptions {
  cursor: string | undefined;
  limit: string | undefined;
}

export interface CollectPagesOptions {
  cursor?: string;
  limit?: string;
  all: boolean;
}

export interface CollectPagesResult<T> {
  items: T[];
  /** The next page's cursor, present only when more pages exist and `all` was false -- the caller prints this to stderr. */
  nextCursorToPrint?: string;
}

/** The hard cap on pages followed with `--all`, so a server that never reports `hasNextPage: false` cannot loop this CLI forever. */
export const MAX_PAGES = 1000;

export class TooManyPagesError extends Error {
  constructor() {
    super(`--all exceeded the maximum of ${MAX_PAGES} pages without the API reporting hasNextPage: false.`);
    this.name = "TooManyPagesError";
  }
}

export async function collectPages<T>(
  fetchPage: (options: FetchPageOptions) => Promise<Page<T>>,
  options: CollectPagesOptions,
): Promise<CollectPagesResult<T>> {
  const items: T[] = [];
  let cursor = options.cursor;
  let pagesFetched = 0;

  while (true) {
    const page = await fetchPage({ cursor, limit: options.limit });
    items.push(...page.items);
    pagesFetched++;

    if (!options.all) {
      if (page.pageInfo.hasNextPage && page.pageInfo.nextCursor !== null) {
        return { items, nextCursorToPrint: page.pageInfo.nextCursor };
      }
      return { items };
    }

    if (!page.pageInfo.hasNextPage || page.pageInfo.nextCursor === null) return { items };
    if (pagesFetched >= MAX_PAGES) throw new TooManyPagesError();
    cursor = page.pageInfo.nextCursor;
  }
}
