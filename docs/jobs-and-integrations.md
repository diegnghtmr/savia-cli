# Jobs, uploads, and integrations

[Command reference](commands.md) · [Output and exit codes](output.md)

## Report run

`savia report run --input <file>` sends one authenticated, workspace-scoped
`POST /v1/report-runs`. CLI tokens need `reports:read`; authorization and report
eligibility remain server-owned. The workspace comes from `--workspace` or active
workspace config. There are no positional IDs, inline preset flags, query flags,
or `--if-match`, and no If-Match header is sent. Creation is keyed and never
retried automatically, including after a timeout, socket drop or server error.

The input must be a regular UTF-8 JSON object of at most **65,536 bytes**; invalid
UTF-8 is rejected. `format` is required and must be `json`, `csv` or `pdf`.
Exactly one selector **key must be present**: `definitionId` (UUID or null), or
`preset` (one of the following values or null):

`monthly_summary`, `cash_flow`, `expenses`, `income`, `budget`, `net_worth`,
`debts`, `funds`, `family_workspace`, `multi_currency`, `forecast`,
`period_comparison`.

A single null selector is valid: `{"definitionId":null,"format":"json"}` and
`{"preset":null,"format":"csv"}` both satisfy the contract. Both selector keys,
even both null, are invalid; neither key is also invalid. Optional `filters` is
an open JSON object (not null or an array), allowing arbitrary nested JSON
properties. No date-range, financial-limit or filter business rules are added.
Unknown top-level properties are rejected; input is not normalized or redacted.

Example `report.json`:

```json
{
  "preset": "monthly_summary",
  "format": "pdf",
  "filters": { "period": "2026-01", "categories": [] }
}
```

```sh
# Interactive preview and explicit consent; return immediately after acceptance.
savia report run --input report.json
# Automation: keep preview, then optionally wait for a terminal report resource.
savia report run --input report.json --yes --wait --output json
# Deliberate replay attempt: preserve the recorded key and original inputs.
savia report run --input report.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

Supply `--idempotency-key <uuid>` or let the CLI generate one UUID once. The
same key appears in the flushed stderr preview and request. Method/path,
workspace, key and escaped payload always preview before consent or POST, even
with `--yes` or `--quiet`; protect captured stderr because it contains report
filters. A TTY requires explicit `yes`. Refusal, EOF or Ctrl+C during confirmation
sends no request and exits `130`. Noninteractive use without `--yes` exits `2`
with no request. Preview failure cannot authorize creation. Config and
credentials are unchanged.

The response is a strict **ReportRun**, not a generic job or report rows.
Required metadata: UUID `id`, `status` (`queued`, `processing`, `completed`,
`failed`), `format` (`json`, `csv`, `pdf`), and calendar-valid `createdAt` with
a timezone. Optional nullable metadata: UUID `definitionId`/`snapshotId`, string
`preset` (not restricted to the request preset enum), URI `downloadUrl`, and
date-time `expiresAt`. Extra response fields are rejected. Returned ID, format
and other metadata need not equal request values. Generic valid JSON 2xx bodies
remain accepted, including 200/201/202; empty 204 or malformed bodies fail.

**Output:** JSON preserves the complete returned record, including original
timestamps, offsets, fractional seconds, nulls and omissions. Quiet prints the
returned report-run ID. Table/CSV show only `ID`, `STATUS`, `FORMAT`, `CREATED AT`,
using the validated raw timestamp rather than financial or timezone formatting.
Optional preset text and download links are not summary cells. A URI is
structural metadata, not permission to forward credentials or retrieve content:
the CLI never fetches a download link or saves a report file.

**Waiting is opt-in:** the default prints the accepted resource immediately,
without a GET. Queued, processing and completed resources exit `0`; failed
resources are printed with a fixed failure diagnostic and exit `1`. With
`--wait`, an already completed or failed resource still needs no GET. Otherwise,
GETs target only `/v1/report-runs/{returnedId}` at the configured API origin,
with authentication and workspace headers but no idempotency key or query.
Polling starts after a one-second sleep and proceeds sequentially every second.
Only queued/processing continue; completed/failed are terminal.

The overall waiting deadline is **120 seconds after acceptance**, separate from
the creation request's configured timeout (default 30 seconds). Each sleep and
GET is bounded by the remaining waiting budget, and each GET also respects the
configured request timeout. No request starts after cancellation or deadline.
Any GET API, transport or schema error stops immediately: no transient retry,
creation replay or compensating write occurs. Timeout exits `1`; HTTP failures
retain the shared exit codes, including fixed authentication text for 401.

Ctrl+C after acceptance cancels **local waiting only** (exit `130`), not the
server report run. Waiting failure, timeout or cancellation prints the last
validated resource and its accepted ID recovery diagnostic; it never claims
that no write was sent or that the server job was cancelled. The server continues
independently. Record the accepted ID and preview key for recovery. A deliberate
retry must explicitly reuse the key and original payload/workspace/API; a new
key is not a replay guarantee. The CLI does not promise backend exactly-once
behavior, replay availability, or report eligibility, and local tests do not
prove production integration.

Report downloads remain future work; a report preset named
`forecast` is distinct from the metadata-only `forecast balance` command described
in [Output and exit codes](output.md#exit-codes). Metadata-only export creation is described next.

## Report export: create metadata, not files

`savia report export --input <file>` sends one authenticated, workspace-scoped
`POST /v1/export-jobs` and prints the returned **ExportJob metadata**. It does not
retrieve, open or save export content. Select the workspace with `--workspace`
or active workspace config. There are no positional IDs, inline format/resource/
date filters, `--if-match`, download flags or output-file flags. No query or
If-Match header is sent.

**Authorization differs between creation and waiting:** POST requires
`reports:write`; optional waiting GETs require `reports:read`. Default
`savia auth login` requests read scopes only, not `reports:write`. Request the
needed scopes explicitly through the existing login flow, for example:

```sh
savia auth login --scope reports:write --scope reports:read
```

The server owns authorization and export eligibility. The command does not
locally reject a stored scope list, add scopes, log in, refresh credentials or
grant privileges. `--yes` bypasses confirmation only; it never grants a scope.
An API 403 retains exit `6`, including any required scope named by the server.

Input must be a regular UTF-8 JSON object of at most **65,536 bytes**. Invalid
UTF-8 is rejected. Required `format` is `csv`, `json_backup` or `xlsx`. Optional
nonnullable `resource` is `all`, `transactions`, `accounts`, `budgets`, `debts`
or `report`. Independent optional fields are nullable UUID `resourceId` and
nullable calendar dates `from`/`to` (`YYYY-MM-DD`). Unknown top-level properties
are rejected. No resource default, resourceId dependency, format/resource pairing,
date ordering, minimum date, or business rule is inferred. Format alone is valid;
null and omitted optionals remain distinct, and reversed valid dates are forwarded
unchanged.

Example `export.json`:

```json
{
  "format": "json_backup",
  "resource": "all",
  "resourceId": null,
  "from": null,
  "to": null
}
```

```sh
# Interactive: preview, then explicitly confirm creation; return immediately.
savia report export --input export.json
# Automation: preview remains on stderr; optionally wait for terminal metadata.
savia report export --input export.json --yes --wait --output json
# Deliberate retry attempt: retain the recorded key and all original inputs.
savia report export --input export.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

Supply `--idempotency-key <uuid>` or let the command generate one UUID once.
Method/path, workspace, that same key and the complete escaped payload are flushed
to stderr before consent or POST, including with `--yes`/`--quiet`. Protect
captured previews. Explicit TTY `yes` is required without `--yes`; refusal, EOF
or Ctrl+C during confirmation sends no request and exits `130`. Noninteractive
use without `--yes` exits `2` with no request. Preview failure cannot authorize
creation. Local config and credentials are not changed, and no automatic POST
retry or compensating write occurs after timeout, drop or API failure.

The strict response contains required UUID `id`, `status` (`queued`, `processing`,
`completed`, `failed`), `format` (`csv`, `json_backup`, `xlsx`) and calendar-valid
`createdAt` with a timezone. Optional nullable fields are URI `downloadUrl` and
date-time `expiresAt`; no report-run fields, progress, rows or error payload are
invented. A completed job need not have a download URL. Returned ID and format
need not match the request. Generic valid JSON 2xx handling remains, including
200/201/202; empty 204 and malformed successful bodies fail with exit `1`.

JSON preserves the complete validated record, raw timestamps/offsets/fractions,
nulls and omissions. Quiet prints the returned export ID. Table/CSV show only
`ID`, `STATUS`, `FORMAT`, `CREATED AT`, retaining the raw timestamp without
financial or timezone formatting. Link values may contain sensitive metadata:
protect captured JSON. Structural URI validation accepts non-HTTP schemes but
never authorizes fetching a link, forwarding credentials, opening a browser or
saving a file. Even a completed job remains metadata-only output.

**Default is immediate:** queued, processing and completed metadata exit `0`,
without a GET. Failed metadata is still printed with a fixed diagnostic and exit
`1`. With `--wait`, an initially completed/failed job also needs no GET. Otherwise,
the first GET follows a one-second sleep, then polling is sequential every second
at `/v1/export-jobs/{returnedId}` on the configured API origin, with auth/workspace
headers and no key, query or body. Only queued/processing continue; completed/
failed are terminal.

The waiting deadline is **120 seconds after acceptance**, independent of the
creation request timeout (default 30 seconds). Waiting sleeps and GETs are bounded
by that deadline. GETs also retain the configured per-request timeout, or the
transport's 30-second default when no override is set; cancellation signals prevent
a fresh request timeout from extending the wait deadline. Any GET API, transport
or schema error stops immediately, without transient retries or POST replay.

Waiting failure, timeout or local Ctrl+C prints the last validated metadata and:

```text
Export job <accepted ID> was accepted; the server continues independently. No automatic retry.
```

Timeout exits `1`; local waiting cancellation exits `130`. API failures retain the
shared exit mappings, including fixed authentication text for 401 (exit `3`).
Cancellation stops local waiting only, not the server job; after acceptance the
CLI never claims no write was sent. Retain the accepted ID and preview key for
recovery. If deliberately retrying, explicitly reuse the original key and unchanged
payload/workspace/API rather than silently choosing a new key. Backend atomicity,
exactly-once behavior, replay availability/retention, authorization and production
job readiness are not proven by these local CLI behaviors or tests.

Download/file export behavior and Forecast result retrieval remain future work.

## Forecast balance: Job metadata only

`savia forecast balance --input <file>` creates one balance-forecast job with
`POST /v1/forecasts/balance`. Its output is generic **Job metadata**, not a Forecast
result, balance series, projection or financial calculation. It never follows
`resultResourceId`, fetches `/v1/forecasts/{id}`, follows ProblemDetails URLs,
opens a browser or saves a result file. No `forecast show` command is implemented.

Creation requires a bearer token authorized for `reports:read`, a UUID workspace
from `--workspace` or active workspace config, and a UUID idempotency key.
Default `savia auth login` already requests `reports:read`. Waiting GETs use
`/v1/jobs/{acceptedJobId}` with authentication and the selected workspace but no
named scope requirement in the contract. The server owns authorization and account
eligibility; the command does not gate on stored scope lists, log in, refresh
credentials or grant privileges. Config and credentials remain unchanged.

Input must be a regular UTF-8 JSON object of at most **65,536 bytes**; invalid UTF-8
is rejected. There are no required properties, so `{}` is valid, but the input file
itself is still required. Only these optional, nonnullable properties are accepted:

| Property | Contract |
| --- | --- |
| `horizonDays` | Integer from 1 through 730 |
| `accountIds` | Array of unique UUID strings; empty is valid |
| `includeScenarios` | Boolean |

Unknown fields are rejected. Uniqueness follows raw JSON string equality, without
case normalization. The server's `horizonDays: 90` and `includeScenarios: false`
defaults are not inserted into the payload. Omission remains omission; no account
lookup, minimum eligible balance, account-scope rule, date ordering or other
business decision is inferred client-side.

Example `forecast.json`:

```json
{
  "horizonDays": 90,
  "accountIds": [],
  "includeScenarios": false
}
```

```sh
# Interactive: preview, then explicit yes/no consent; return accepted metadata.
savia forecast balance --input forecast.json
# Automation: preview remains on stderr; optionally wait for terminal Job metadata.
savia forecast balance --input forecast.json --yes --wait --output json
# A deliberately repeated attempt must retain its original key and inputs.
savia forecast balance --input forecast.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

No positional IDs, inline horizon/account/scenario flags, If-Match, download or
output-file flags are accepted. Supply `--idempotency-key <uuid>` or let the CLI
generate one UUID once. The complete escaped method/path, workspace, key and
payload preview is flushed to stderr before consent and POST, even with `--yes`
or `--quiet`. Protect captured previews. A TTY requires explicit `yes` without
`--yes`; refusal, EOF or Ctrl+C during confirmation sends no request and exits
`130`. Noninteractive use without `--yes` exits `2` with no request. Preview failure
cannot authorize creation. No creation request is automatically retried, including
after a timeout, socket drop or API error. No query or If-Match is sent.

The strict Job contains required UUID `id`, unconstrained string `type` (including
empty strings), `status`, and calendar-valid timezone-bearing `createdAt`.
Statuses are `queued`, `processing`, `completed`, `failed`, `cancelled`,
`dead_letter`. Optional nullable metadata is integer `progressPercent` (0–100),
UUID `resultResourceId`, `error` (ProblemDetails), and date-times `startedAt`/
`completedAt`. There is no type-equals-forecast, lifecycle/date-order, progress/
status-consistency or required completed-result/failed-error rule. Unknown Job
fields are rejected. Generic valid JSON 2xx bodies remain accepted, including
200/201/202; empty 204 and malformed successful bodies fail.

Embedded ProblemDetails is raw data, not a normalized HTTP error. Required fields
are URI-reference `type`, string `title`/`code`/`traceId`, and integer `status`
(100–599). Relative, absolute and empty URI references are allowed. Optional
nonnullable fields are string `detail`, URI-reference `instance`, boolean
`retryable`, and `errors`: an array of strict FieldViolation objects containing
only required string `field`, `code`, `message`, with empty strings permitted.
ProblemDetails allows arbitrary additional JSON properties, but known fields and
every violation entry are validated without filtering invalid entries or inserting
defaults. URI references never authorize retrieval or credential forwarding.

**Output:** JSON preserves the complete Job, nested problem extras, raw timestamp
fractions/offsets, nulls and omissions. Quiet prints the latest returned **Job ID**,
never `resultResourceId`. Table/CSV columns are `ID`, `STATUS`, `PROGRESS`,
`CREATED AT`; missing/null progress is an empty cell, integers are decimal text.
The arbitrary `type`, problem messages and linked result ID are not summary cells.
Timestamps remain raw; no Money or configured-timezone formatting is claimed.
Raw metadata can contain sensitive details, so protect captured JSON.

**Default is immediate:** queued/processing/completed metadata exits `0` with no
GET. Failed, server-cancelled and dead-letter metadata is still printed, with
`Error: forecast job <status>.` and exit `1`; arbitrary nested error text is not
used as that diagnostic. With `--wait`, all four terminal statuses return without
a GET. Otherwise, the first GET follows a one-second sleep, then polls sequentially
every second using the initially accepted Job ID—even if later returned IDs differ.
No idempotency key, body, query or If-Match is sent on GETs, and no Forecast result
or linked URL is fetched after completion.

Waiting lasts at most **120 seconds after acceptance**, separate from creation's
request timeout. Each sleep/GET is bounded by the waiting deadline. GETs retain
the configured per-request timeout, or the existing transport's 30-second default
when unset; the polling cancellation signal prevents a request from extending
the overall deadline. Any GET API, transport or schema failure stops immediately,
with no transient retry, POST replay or compensating write.

Waiting failure, timeout or local Ctrl+C outputs the last validated Job and:

```text
Forecast job <accepted ID> was accepted; the server continues independently. No automatic retry.
```

Timeout exits `1`; local cancellation exits `130` with
`Cancelled: local forecast waiting stopped.` This differs from a returned server
`cancelled` status (exit `1`). API errors retain the shared exit mappings, including
the fixed authentication line for 401 (exit `3`) and 403 exit `6`. After acceptance,
the CLI never claims no write was sent or that local cancellation cancelled the
server job. Retain the accepted ID and preview key for recovery. Deliberate repeats
must explicitly reuse the original key and unchanged payload/workspace/API.
Backend authorization, job lifecycle/readiness, atomicity, exactly-once execution,
replay availability and production integration remain unproven by local CLI tests.
Forecast result/series retrieval and downloads remain deferred.

## Scenario run: synchronous, bodyless result

`savia scenario run <scenarioId>` sends one authenticated, keyed, workspace-scoped
`POST /v1/scenarios/{scenarioId}/runs` and prints the synchronous **ScenarioRun**
result. Supply exactly one whole UUID scenario ID. The workspace comes from
`--workspace <uuid>` or active workspace config. The token needs `reports:read`,
which default `savia auth login` already requests. Authorization remains
server-owned: the command does not gate on stored scopes, grant scopes, refresh
credentials, or change local config or credentials.

```sh
# Interactive: preview the bodyless operation, then explicitly consent.
savia scenario run 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
# Automation: preview remains on stderr; print the complete returned result.
savia scenario run 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --yes --output json
# A deliberately repeated attempt must retain its original key and target.
savia scenario run 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

**No request body:** the POST sends zero body bytes, not `{}` or JSON `null`,
and adds no automatic JSON Content-Type. There is no input file or local JSON
loader, query, If-Match, assumption override, download or output-file option.
`--input` and `--wait` are rejected. No GET, run-status lookup, polling, server
cancellation or compensating write is implemented; this is not a generic Job.

Supply `--idempotency-key <uuid>` or let the CLI generate one UUID once. The
same key appears in preview and request, without case normalization. After local
config/workspace/output/authentication preflight, the complete escaped method/path,
workspace, key and `Body: none` preview is flushed to stderr before any write,
even with `--yes` or `--quiet`. Without `--yes`, a TTY requires explicit `yes`;
refusal, EOF or Ctrl+C during confirmation sends no request and exits `130`.
Noninteractive use without `--yes` exits `2` after preview, with no request.
Preview failure cannot authorize a write; `--yes` grants no API privilege.

The closed response requires UUID `id` and `scenarioId`, status `completed` or
`failed`, and nonnull open objects `baseline`, `projected`, and `difference`.
Optional `risks` is a nonnull array of strings; empty objects, empty arrays and
empty risk strings are valid. Open result objects preserve arbitrary nested JSON,
including arrays, nulls and control text. Unknown top-level fields are rejected.
There are no dates, Money, progress, error fields, result links, arithmetic rules,
lifecycle restrictions or request/response ID-equality requirements.

**Output:** default table (or config `output`) and CSV show only `ID`,
`SCENARIO ID`, `STATUS`, using safe validated UUIDs and the status enum. No result
objects, risks, financial summaries or date formatting enter those cells.
`--output json` preserves the entire validated record; protect captured JSON
because arbitrary result and risk text may contain private data. `--quiet` takes
precedence and prints the returned **run ID**, not the requested scenario ID.
A completed resource exits `0`. A failed resource is still printed in the selected
format, followed on stderr by the fixed `Error: scenario run failed.` line and
exit `1`, without displaying arbitrary risk text as an error.

The contract documents `200`; inherited generic valid JSON 2xx handling is
unchanged. Empty/non-JSON successful bodies and invalid ScenarioRun records fail
with exit `1`, without echoing arbitrary response values. Missing workspace or
corrupt config exits `1`, invalid invocation/UUID exits `2`, and absent/expired/
rejected authentication exits `3` (401 uses the fixed authentication line).
API errors retain the shared exit mappings: 403 `6`, 404 `7`, 409/422 `8`,
429 `9`, 5xx `10`, and other errors `1`.

No automatic retry occurs after timeout, dropped connection, API error or invalid
response. Such failures may follow a successful server operation; after sending,
the CLI never promises that no write occurred. Retain the preview key and reuse
the unchanged scenario/workspace/API for a deliberate retry attempt. A new key is
not a replay guarantee. Backend authorization, atomicity, exactly-once execution,
replay availability and production integration are not proven by local CLI tests.

## Import: upload once, return immediate metadata

`savia import --file <path>` sends one authenticated, workspace-scoped native
multipart `POST /v1/import-jobs`. CLI tokens need `transactions:write`; default
login requests read scopes only. Request this write scope through the existing
login flow when needed. Authorization and import eligibility remain server-owned:
there is no local stored-scope grant, credential refresh or config change.

```sh
savia auth login --scope transactions:write
# Interactive: capture bytes, preview metadata, then explicitly consent.
savia import --file statement.csv --format-hint csv
# Automation: preview still appears on stderr; return the raw ImportJob.
savia import --file statement.bin --yes --output json
```

**File policy:** the owner-selected client FILE-byte cap is **20 MiB
(20,971,520 bytes)**, not a backend limit or a limit on the complete multipart
body. Empty files and arbitrary binary bytes are allowed. No text/JSON parsing,
recoding, extension filtering, MIME inference or format inference occurs.
`--format-hint` accepts only an explicit `csv`, `xlsx`, `qif`, `ofx` or `qfx`;
when omitted, no formatHint part is sent. The runtime generates the multipart
boundary and the file part uses the captured basename, never the full local path.

Capture finishes before consent using a bounded read with a cap-plus-one overflow
check. Missing, unreadable, nonregular files and symlinks in any user-path
component are rejected, including components hidden by `..`. Opening requires
no-follow and nonblocking facilities and a regular-file descriptor check;
unavailable facilities fail closed. FIFO/socket input does not authorize upload.
The detached bytes are not reread after consent even if the path is changed.
Component inspection does **not** eliminate concurrent ancestor replacement
races, and reading a concurrently modified file is not an atomic immutable
snapshot. No permission or privilege workaround is attempted.

**Metadata-only preview:** the existing consent helper flushes escaped method,
route, workspace, key, captured basename, FILE-byte count, explicit hint (if any),
and credential-free configured API origin before POST, even with `--yes` or
`--quiet`. It never previews file contents or the full private file path. Protect
captured stderr: basenames and workspace/key metadata may still be private.
Supply a UUID `--idempotency-key` or let the CLI generate one UUID once for both
preview and request. Without `--yes`, a TTY requires explicit `yes`; no, EOF or
Ctrl+C during confirmation exits `130` without POST. Noninteractive use requires
`--yes` (otherwise exit `2` after preview). Preview failure cannot authorize a
write, and `--yes` is not an authorization grant. Duplicate flags are rejected.

**Immediate response only:** the closed ImportJob requires UUID `id`, status
`uploaded`, `analyzing`, `awaiting_mapping`, `awaiting_confirmation`, `processing`,
`completed`, `failed` or `rolled_back`, any string `fileName`, and timezone-bearing
calendar-valid `createdAt`. Optional nullable fields are UUID `accountId`,
`detectedFormat` (the five formats above), and integer `totalRows`, `validRows`,
`duplicateRows`, `errorRows`. Missing and null stay distinct; signed/large integer
counts are not summed or constrained by positivity, safe-integer, ownership,
request equality or lifecycle rules. Date-time validation follows the existing
report calendar/offset/fraction precedent; second 60 is a structural allowance,
not validation against announced leap seconds or a claim of full RFC strictness.

JSON preserves the raw validated resource, timestamps, fractions, offsets, nulls
and omissions. Quiet prints its returned ID. Table/CSV columns are `ID`, `STATUS`,
`FILE`, `CREATED AT`; filename display controls are escaped, not rejected by the
schema, and dates remain raw. Failed metadata is still visible with fixed
`Error: import failed.` and exit `1`; all other immediate statuses exit `0`,
without promising completion. Generic valid JSON 2xx handling remains unchanged;
empty/non-JSON/malformed success bodies or invalid resources fail with exit `1`.
API failures retain the shared D5 public diagnostic and exit-code mapping.

There is no `--input`, `--wait`, implicit commit/rollback, mapping/confirmation
write, GET, polling, download, receipt or provider action. Uploads reject both
same-origin and cross-origin redirects rather than following them; legacy JSON
request redirect behavior is unchanged. No automatic retry or replay occurs.
After a dispatched network/timeout/redirect/unexpected-response failure, stdout
is empty and a fixed uncertainty diagnostic retains the key without inventing an
accepted ID or claiming no write occurred. Retain the key and original file bytes,
workspace and API for manual recovery; do not infer safe replay, exactly-once
execution or server cancellation. Backend replay availability, authorization,
import lifecycle and production readiness remain unproven by local CLI behavior.

## Receipts: upload once, read the OCR result later

`savia receipt scan --file <path>` sends one authenticated, workspace-scoped
multipart `POST /v1/receipts` with an `Idempotency-Key` (generated as a UUID
unless `--idempotency-key` is given). CLI tokens need `transactions:write`.
The same upload policy as `savia import` applies: regular files only, no
symlinks, at most 20 MiB, read once before the metadata-only preview on stderr.

`--processing savia|external_provider` sends `processingPreference`; when it is
omitted the API default (`savia`) applies. `device_result` is not offered
because the CLI never produces on-device OCR output.

```sh
savia receipt scan --file ticket.jpg
savia receipt scan --file ticket.jpg --yes --quiet   # prints the receipt ID
savia receipt show <receipt-id>                       # status and OCR fields
```

The command returns the accepted receipt (columns `ID STATUS FILE LOCATION
MERCHANT TOTAL CREATED AT`) without waiting for OCR. A `failed` receipt prints
`Error: receipt processing failed.` and exits `1`. API problems use the stable
exit codes; an uncertain outcome after dispatch prints the key to retain and is
never retried automatically. `savia receipt show <uuid>` (`transactions:read`)
reads the receipt; OCR values are escaped for display. Confirming a receipt into
a transaction is not a CLI command yet.

## AI providers and agent conversations

`savia ai provider list` uses the selected workspace and needs a CLI token with
`workspace:admin`. It lists supported providers, their credential types, policy
status, and available models. `--output json` prints the descriptor array;
`--quiet` prints provider IDs only.

`savia ai ask` takes one question (1–20,000 characters) as an argument. It
creates a conversation unless `--conversation` supplies an existing UUID,
then sends the question to that conversation. Each POST carries a separate
UUID `Idempotency-Key`. The CLI reads the `text/event-stream` response once
and writes assistant text to stdout and the conversation ID to stderr. Agent
errors exit `1`; there are no automatic retries. If an action requires approval,
approve it in the Savia web or mobile app. The CLI never decides an approval.

```sh
savia ai ask "What did I spend on groceries last month?"
savia ai ask "What about this month?" --conversation <conversation-id>
savia ai conversation list --all --output json
```

Both conversation commands need `reports:read` and honor `--workspace` or the
active workspace. Conversation listing uses cursor pagination. The CLI does not
manage AI credentials or change the default AI model.

## MCP grants

`savia mcp grant list` lists grants with cursor pagination. `savia mcp grant
revoke <uuid>` previews the bodyless DELETE on stderr before prompting for
consent; noninteractive use requires `--yes`. Revocation sends an
`Idempotency-Key` generated as a UUID unless `--idempotency-key` is provided,
and is never retried automatically. Neither operation sends `X-Workspace-Id`.
Both need `workspace:admin`; `--yes` does not grant authorization. The CLI
does not create grants.

```sh
savia mcp grant list --all --quiet
savia mcp grant revoke <grant-id> --yes
```
