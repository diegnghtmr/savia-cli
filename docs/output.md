# Output and exit codes

[Command reference](commands.md) · [Configuration](configuration.md)

## Output

Every product command past `auth`/`config` (`savia workspace list/use/show`
and `savia account list/create/update/close`, plus `savia transaction list/add/update/void`, `savia transfer create/exchange`, `savia budget show/allocate`, and `savia fund contribute`, and `savia report run/export`, and `savia forecast balance`, and `savia scenario run`, `savia import`, `savia receipt scan/show`, `savia ai provider list`, `savia ai conversation list`, and `savia mcp grant list`) shares the same small flag/rendering layer:

- `--output table|json|csv` — selects the renderer for a successful result;
  default is config `output`, else `table`. Table is aligned columns with a
  header row and no ANSI colors. JSON preserves API field values and key
  order: workspace lists print the items; account lists print the response
  object with `items` and `pageInfo` (transaction lists do too). CSV is RFC 4180 field quoting with a header row. Money and supported date views
  in table/CSV output are formatted with `Intl` ([transaction timestamps](finance.md#transactions) are preserved), using the locale from
  `LC_ALL`/`LC_MESSAGES`/`LANG` (first one set, POSIX `C`/`POSIX` treated as
  unset), falling back to `en-US` -- JSON output is never touched by this,
  since it stays raw.
- `--quiet` — prints nothing on success except what a script needs: for a
  list command, just each item's id, one per line.
- `--workspace <uuid>` — overrides config `workspace_id` for a
  workspace-scoped call (`X-Workspace-Id`). Neither set is a clear error:
  "no active workspace — run 'savia workspace use \<id>'".
- A list operation backed by the contract's `cursor`/`PageInfo` pagination
  additionally takes `--cursor <c>` (fetch exactly that one page),
  `--all` (follow every page until exhausted, capped at 1000 pages so a
  non-converging server cannot hang the CLI forever), and `--limit <n>`
  (page size, when the operation supports it). Without `--all`, the next
  page's cursor is printed to stderr when more pages exist.
- An unknown flag is an invocation error (exit `2`) naming exactly that
  flag, e.g. `Error: unknown flag: --bogus`.

## Exit codes

An `application/problem+json` error from the API is printed as `Error:
<title>: <detail> (code <code>, trace <traceId>)` (the trailing `: <detail>`
is omitted when the response has none), with the required scope appended
when a `403` body names one. Commands using the shared API error mapper use
the HTTP mappings below; local failures and command-specific outcomes use the
remaining codes:

| Exit | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Generic failure |
| `2` | Invalid invocation |
| `3` | Missing or locally expired credentials, or an authenticated API request rejected with `401` |
| `4` | Device authorization denied (`auth login` only) |
| `5` | Device authorization expired/timed out (`auth login` only) |
| `6` | Forbidden (`403`, e.g. missing CLI scope) |
| `7` | Not found (`404`) |
| `8` | Conflict, stale precondition, or validation (`409`/`412`/`422`) |
| `9` | Rate limited (`429`) |
| `10` | Server error (`5xx`) |
| `130` | Cancelled (`auth login`, refusal/EOF/Ctrl+C during write confirmation, or local report/export/forecast waiting) |
