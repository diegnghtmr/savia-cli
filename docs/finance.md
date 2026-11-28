# Workspace and finance commands

[Command reference](commands.md) · [Output and exit codes](output.md)

## Workspaces

The [API contract](https://github.com/diegnghtmr/savia-backend/blob/main/openapi/savia.openapi.yaml) defines `listWorkspaces`/`getWorkspace` for these
commands; neither is a workspace-scoped operation itself (no
`X-Workspace-Id` is sent), since they are exactly how a workspace gets
selected in the first place.

- `savia workspace list` — lists every workspace the token can see, table
  columns `ID`, `NAME`, `ROLE`, `CURRENCY`, and `ACTIVE` (`*` marks the one
  matching config `workspace_id`); `--output json` prints the raw API items
  without the `ACTIVE` marker.
- `savia workspace use <id|name>` — resolves `<id|name>`: a UUID is used
  directly, anything else is matched by exact name against every visible
  workspace (zero matches is "not found", exit `7`; more than one is an
  "ambiguous workspace name" error listing every match, exit `1`). Verifies
  the resolved id with `GET /v1/workspaces/{id}`, stores it as config
  `workspace_id`, and prints the selected workspace.
- `savia workspace show [<id>]` — shows the given workspace, or the active
  one (config `workspace_id`) when none is given; a clear error (exit `1`)
  when neither is available, checked before any network call.

## Create a transfer safely

`savia transfer create --input transfer.json` sends exactly one authenticated,
keyed `POST /v1/transfers` in the selected UUID workspace. CLI tokens need
`transactions:write`. The API describes this as a same-currency transfer;
account eligibility and financial business rules remain server-owned.
The CLI does not look up accounts or synthesize two transaction writes.

Example `transfer.json`:

```json
{
  "sourceAccountId": "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "destinationAccountId": "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
  "amount": { "amountMinor": "12500", "currency": "USD" },
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "description": "Move funds between accounts"
}
```

```sh
savia transfer create --input transfer.json
savia transfer create --input transfer.json --yes --output json
# Deliberate retry: reuse the recorded key and all original inputs.
savia transfer create --input transfer.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

| Input | Contract |
| --- | --- |
| `sourceAccountId`, `destinationAccountId` | Required whole UUID strings |
| `amount` | Required strict Money: signed integer-string `amountMinor`, uppercase three-letter `currency` |
| `occurredAt` | Required valid date-time; preserve the supplied timestamp/offset |
| `fee` | Optional strict Money; null is not allowed |
| `description` | Optional string up to 500 Unicode code points, or null |

Input is a regular UTF-8 JSON object of at most **65,536 bytes**. Unknown fields
are rejected. Omitted fields remain omitted, null description is retained, and
signed/huge/leading-zero amounts are not converted to Number. No positivity,
account-inequality, fee-currency or sum restrictions are invented client-side.
No rate calculations, provenance fields or configuration writes are added.

**Preview and consent:** stderr always shows method/path, workspace, key and
escaped payload, even with `--yes` or `--quiet`. A supplied UUID key is preserved;
otherwise one key is generated and reused for preview/header. TTY confirmation
requires explicit consent; no/EOF/Ctrl+C during confirmation sends no write.
Noninteractive input requires `--yes`, which bypasses confirmation only, not
preview or API authorization. `--if-match`, query/filter flags and exchange
rate flags are not supported.

**Uncertain failures:** there is no automatic retry after Retry-After, server
failure, socket drop or timeout. An error can follow a successful write. Record
the preview key for a deliberate retry with unchanged payload and workspace/API;
a new key is not a replay guarantee. Local fake API tests do not prove backend
atomicity, replay behavior or production integration.

**Output:** the documented `201` response is a raw, strict Transfer; existing
schema-valid JSON 2xx handling remains, while empty `204` fails validation.
Required fields are `id`, source/destination account IDs and Money amounts,
`occurredAt` and status (`draft`, `pending`, `confirmed`, `reconciled`, `voided`).
Optional fee and transactionId are nonnullable; exchangeRate/referenceRate may
be null or signed decimal strings. Description, executedRate, source, createdAt,
version and ConvertedMoney are not response fields. Returned values need not
match the request. JSON preserves the raw singleton, quiet prints its returned
ID, and table/CSV use ID, STATUS, SOURCE ACCOUNT ID, DESTINATION ACCOUNT ID,
SOURCE AMOUNT, DESTINATION AMOUNT, OCCURRED AT. Both amount columns use exact
currency-aware minor-unit Intl formatting; timestamps retain original offsets,
with no timezone policy expansion. Currency exchange is described below.

## Exchange currencies with explicit amounts and rates

`savia transfer exchange --input exchange.json` sends one authenticated,
workspace-scoped, keyed `POST /v1/currency-exchanges`. CLI tokens need
`transactions:write`. The CLI does not fetch rates, infer a destination amount,
allocate fees, calculate gains/losses or synthesize multiple transaction writes.

Example `exchange.json`:

```json
{
  "sourceAccountId": "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "destinationAccountId": "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
  "sourceAmount": { "amountMinor": "10000", "currency": "USD" },
  "destinationAmount": { "amountMinor": "9200", "currency": "EUR" },
  "executedRate": "0.920000000000000000",
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "description": "Currency exchange recorded from receipt"
}
```

```sh
savia transfer exchange --input exchange.json
savia transfer exchange --input exchange.json --yes --output json
# Deliberate retry: preserve the original key, payload and workspace/API.
savia transfer exchange --input exchange.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

| Input | Contract |
| --- | --- |
| `sourceAccountId`, `destinationAccountId` | Required whole UUID strings |
| `sourceAmount`, `destinationAmount` | Required strict Money objects, supplied independently |
| `executedRate` | Required signed decimal string; null is not allowed |
| `occurredAt` | Required valid date-time, preserved with its original offset |
| `referenceRate` | Optional signed decimal string; null is not allowed in the request |
| `fee` | Optional strict Money; null is not allowed |
| `description` | Optional string up to 500 Unicode code points, or null |

Money follows create's strict signed integer-string / uppercase three-letter
currency contract. Rates match `^-?[0-9]+(?:\.[0-9]+)?$`; negative values, zero,
leading zeros and arbitrary decimal precision remain strings. Input uses the
same regular UTF-8 JSON object reader, capped at **65,536 bytes**. Omitted
optionals remain omitted and null description is retained. Unknown fields,
including `amount`, `exchangeRate` and provenance fields, are rejected. The
server decides financial eligibility; no positivity, account-inequality,
currency-difference or amount/rate consistency rules are added client-side.

Preview, generated/supplied UUID key lifecycle and consent match transfer
create: always-on escaped stderr preview, even with yes/quiet; explicit TTY
confirmation or `--yes` for noninteractive input. Refusal/EOF/Ctrl+C during
confirmation sends no write. Confirmation grants no scope. There is no lookup
GET, If-Match, config mutation or automatic retry after Retry-After, server
failure, drop or timeout. An uncertain failure can follow a successful write;
a new key is not a replay guarantee. Fake API tests do not establish backend
atomicity, production integration or exactly-once behavior.

**Executed versus returned rates:** `executedRate` is a required request field,
not a Transfer response field. Returned `exchangeRate` is optional and nullable;
returned `referenceRate` is also nullable, unlike request `referenceRate`.
Do not infer an equality relation between requested and returned rates or
amounts. Exchange reuses create's strict raw Transfer response, generic valid
JSON 2xx policy (not empty `204`), all valid statuses and seven output columns.
JSON preserves returned values; quiet prints the returned ID; table/CSV retain
exact minor-unit Intl amounts and original timestamps with no timezone expansion.

## Transactions

`savia transaction list` calls only `GET /v1/transactions` with bearer auth
and the selected UUID workspace's `X-Workspace-Id`. CLI tokens need
`transactions:read`. It does not mutate data, request consent, resolve names,
or persist a workspace override. Creation, updates, and reason-bearing void
operations are described below.

```sh
savia transaction list
savia transaction list --account-id 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --from 2026-01-01 --to 2026-01-31
savia transaction list --category-id 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --status confirmed --query 'groceries' --output csv
savia transaction list --all --output json
savia transaction list --cursor '<opaque cursor>' --quiet
```

- Default: exactly one page, limit `50`; `--limit` accepts `1`–`200`.
  Cursors are opaque. `--all` retains every filter while following pages,
  with the shared 1000-page cap. A nonterminal page needs a usable cursor;
  terminal `nextCursor` can be absent or null. Without `--all`, a next cursor
  is printed on stderr.
- `--account-id` and `--category-id` accept UUIDs, not names. `--from` and
  `--to` require real `YYYY-MM-DD` calendar dates and are sent unchanged.
  The CLI does not infer a timezone, promise inclusive boundaries, or
  impose an undocumented date-range ordering rule.
- `--status`: `draft`, `pending`, `confirmed`, `reconciled`, or `voided`.
  `--query` accepts up to 200 Unicode code points. There are no type, sort,
  name-resolution, or timezone flags.
- Table/CSV columns: `ID`, `TYPE`, `STATUS`, `ACCOUNT ID`, `AMOUNT`,
  `OCCURRED AT`, `DESCRIPTION`. Amounts are scaled from exact integer-string
  minor units using Intl currency fraction metadata and locale conventions;
  no amount passes through JavaScript Number. Controls and bidi formatting
  are escaped in rendered cells. `--quiet` prints transaction IDs only.
- **Timestamp policy:** table/CSV preserve their original timestamp and offset.
  No timezone flag or configured timezone conversion is implemented; the PRD's
  localized, configured-timezone requirement therefore remains unmet.
- JSON preserves the raw response, including signed huge/leading-zero money
  strings, ConvertedMoney, splits, timestamps, and envelope extras. `--all`
  combines items in page order and retains the final page's raw metadata.
  Response checks follow Transaction and its nested contracts, not financial
  sum/rate/business rules. Malformed pages produce no partial output.

These are local CLI behaviors; loopback tests do not prove production API
integration or native platform credential storage.

### Add a transaction safely

`savia transaction add --input transaction.json` sends one authenticated
`POST /v1/transactions` with a UUID workspace and UUID `Idempotency-Key`.
CLI tokens need `transactions:write`; default login requests read scopes only,
and `--yes` never grants privileges. There is no lookup GET, automatic retry,
If-Match flag, or response ETag output for this command.

Example `transaction.json`:

```json
{
  "type": "expense",
  "accountId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "amount": { "amountMinor": "1234", "currency": "USD" },
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "description": "Groceries",
  "categoryId": null
}
```

```sh
# Interactive: preview, then explicitly confirm yes or no.
savia transaction add --input transaction.json
# Automation: preview still goes to stderr, with no prompt.
savia transaction add --input transaction.json --yes --output json
# Deliberate retry uses the recorded key and identical payload/workspace/API.
savia transaction add --input transaction.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input must be a readable regular UTF-8 JSON object file, at most **64 KiB**.
  Required: `type`, UUID `accountId`, `amount`, and date-time `occurredAt`.
  Types: `income`, `expense`, `adjustment`, `refund`, `debt_payment`,
  `fund_contribution`. Money contains only signed integer-string `amountMinor`
  and uppercase three-letter `currency`; huge values and leading zeros stay
  unchanged, never converted to Number.
- Optional `status`: `draft`, `pending`, `confirmed`. Omission is preserved;
  the contract's confirmed default belongs to the server. Optional nullable
  UUIDs: `categoryId`, `payeeId`, `receiptId`. Nullable text: `description`
  up to 500 code points and `notes` up to 2000. `tagIds` must contain unique
  UUIDs. Each split requires Money `amount` and a nonnullable category UUID,
  with optional nullable `notes` up to 500 and unique UUID `tagIds`.
  Unknown fields, including `source`, are rejected. The CLI does not impose
  positivity, split sums, matching currencies, or other business rules.
- The key, method, path, workspace and payload always preview on **stderr**,
  even with `--yes`/`--quiet`; controls are escaped and tokens excluded.
  Financial payloads are visible: protect captured stderr. Without `--yes`,
  explicit TTY consent is required. Refusal, EOF or Ctrl+C during confirmation
  sends zero writes; noninteractive use without `--yes` fails after preview.
- A supplied key must be a UUID; otherwise one is generated once and displayed.
  Record it for deliberate retries. A timeout, network or server failure may
  follow a successful write: **no automatic retry** occurs. A new key is a new
  operation, not a replay guarantee; local fake requests do not prove backend
  exactly-once behavior.
- The documented success is a raw Transaction, not a wrapper or empty 204.
  JSON preserves returned fields; quiet prints its ID. Table/CSV reuse the
  exact minor-unit amounts, escaped cells and original timestamp/offset policy
  above. Returned values are validated against Transaction, not forced to
  match requested status/type/account. API failures use shared exit codes.

### Update a transaction safely

`savia transaction update <id> --input update.json` sends exactly one
`PATCH /v1/transactions/{id}`. It requires a UUID transaction ID, UUID workspace,
a bearer token authorized for `transactions:write`, and a UUID idempotency key.
**Financial PATCH is keyed:** the account metadata exemption does not apply.

Example `update.json`:

```json
{
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "categoryId": null,
  "notes": "Updated receipt details",
  "status": "pending"
}
```

```sh
savia transaction update 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input update.json
savia transaction update 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input update.json --yes --if-match '"version-1"' --output json
# Deliberate retry: reuse the original key, payload, workspace/API and precondition.
savia transaction update 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input update.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input follows the same regular UTF-8 JSON object / **64 KiB** reader as add,
  but must be nonempty. Only `occurredAt`, nullable UUID `categoryId`/`payeeId`,
  nullable `description` (up to 500 code points), nullable `notes` (up to 2000),
  unique UUID `tagIds`, strict `splits`, and `status` (`draft`, `pending`,
  `confirmed`) are editable. Omitted fields remain omitted; null clears are
  passed unchanged. Split Money/category UUID/nullable notes/tags follow the
  same contract as add, without inferred sums, positivity or currency matching.
- Top-level `type`, `accountId`, `amount`, `currency`, `receiptId`, `source`,
  and other unknown/response-only fields are rejected before any request.
- `--if-match` optionally sends the supplied ETag header unchanged, retaining
  quotes. Blank, control-containing or unrepresentable header values are
  rejected; no additional ETag grammar is imposed. A stale precondition maps
  HTTP `412` to exit `8`. The CLI does not fetch an ETag or print response ETags.
- Key generation/supplied-key validation, always-on stderr preview and explicit
  TTY consent are the same as add. `--yes` bypasses only confirmation, not
  scope checks or preview. Noninteractive input without it fails after preview;
  refusal, EOF or Ctrl+C during confirmation sends zero writes.
- No lookup GET or automatic retry occurs, even after Retry-After, timeout,
  dropped connection or server failure. Such a failure can follow a successful
  write. Record the displayed key for a deliberate retry with unchanged inputs;
  a new key is not a replay guarantee, and local tests do not prove backend
  exactly-once behavior.
- The documented success is a raw Transaction. JSON preserves returned money
  strings and timestamps; quiet prints the returned ID. Table/CSV reuse the
  exact minor-unit formatting and original timestamp/offset policy above.
  Validation does not force returned fields to equal requested values.

### Void a transaction with a reason

`savia transaction void <id> --input void.json` sends one authenticated,
keyed `POST /v1/transactions/{id}/void`. This is a **server-side compensating
operation**, not physical deletion, DELETE, or a bodyless close. CLI tokens
need `transactions:write`; the server decides business eligibility, including
restrictions on reconciled transactions.

Example `void.json`:

```json
{ "reason": "Duplicate entry recorded in error" }
```

```sh
savia transaction void 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input void.json
savia transaction void 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input void.json --yes --if-match '"version-1"' --output json
# For a deliberate retry, reuse the recorded key and all original inputs.
savia transaction void 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input void.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input must be a regular UTF-8 JSON object of at most **64 KiB**, containing
  **only** `reason`: a required string of **3–500 Unicode code points**.
  Null, unknown keys, and shorter/longer strings are rejected before a request.
  The reason is preserved verbatim: no trimming, normalization or additional
  nonblank rule. Whitespace-only strings meeting the length bounds are valid.
- Transaction ID, workspace and supplied idempotency key must be whole UUIDs.
  If the key is omitted, one key is generated and reused in preview/header.
  Optional `--if-match` follows update's transportability policy and sends the
  raw quoted value; stale `412` maps to exit `8`. No ETag fetch/output is added.
- Preview always goes to stderr, including with `--yes` or `--quiet`, and
  escapes controls without changing the reason. TTY confirmation is explicit;
  refusal, EOF or Ctrl+C during confirmation sends no write. Noninteractive
  input requires `--yes` after preview. This flag grants no API scope.
- No lookup GET or automatic retry occurs, including after Retry-After,
  timeout, socket drop or server failure. An uncertain failure may follow a
  successful operation. Record the preview key and reuse unchanged payload,
  target, workspace/API and precondition for a deliberate retry; a new key is
  not a replay guarantee. Fake API invocations do not prove backend exactly-once.
- The documented `200` response is a raw Transaction. Existing schema-valid
  generic 2xx handling remains; empty `204` is not a valid Transaction.
  Validation does not invent a returned-status-equals-voided or matching-ID
  restriction. JSON preserves returned money strings/timestamps; quiet prints
  the returned ID. Table/CSV reuse exact minor-unit formatting and original
  timestamp/offset rendering, with no timezone policy expansion.

## Accounts

`savia account list` calls `GET /v1/accounts` with a bearer token and the
selected workspace's `X-Workspace-Id`. CLI tokens need `accounts:read`;
API authorization errors use the [shared exit codes](output.md#exit-codes). Select a UUID
with `--workspace <uuid>` or use config `workspace_id`. An override is
never persisted. This read needs no mutation confirmation.

```sh
savia account list
savia account list --workspace 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --status active --limit 100
savia account list --all --output json
savia account list --cursor '<opaque cursor>' --quiet
```

- `--limit` accepts integers from `1` to `200`, default `50`.
- `--status` filters by `active`, `archived`, or `closed`; omitted means no
  status filter. Cursors are opaque and sent unchanged.
- Table/CSV columns are `ID`, `NAME`, `TYPE`, `CURRENCY`, `STATUS`, and
  `NET WORTH` (the boolean `includeInNetWorth`). The Account schema has no
  balance field. `--quiet` prints only account IDs, one per line.
- `--output json` prints the raw single-page response, including
  `pageInfo`. With `--all`, it combines items in page order and retains the
  final response's metadata. No account fields or timestamps are reformatted.
- Without `--all`, more pages mean `next cursor: <cursor>` on stderr.
  Terminal pages may omit `nextCursor` or set it to null. A page reporting
  `hasNextPage: true` without a usable cursor fails clearly; `--all` also
  fails if the API has not terminated after 1000 pages.

### Create an account safely

`savia account create --input account.json` calls `POST /v1/accounts`.
It requires a bearer token authorized for `accounts:write`, a UUID workspace,
and a UUID `Idempotency-Key`. The default login requests **read scopes only**;
`--yes` never grants write privileges. Obtain a token with the required scope
through the existing authorization flow; server authorization remains authoritative.

Example `account.json` (money minor units are strings, even for huge amounts):

```json
{
  "name": "Everyday",
  "type": "checking",
  "currency": "COP",
  "openingBalance": { "amountMinor": "-125000", "currency": "COP" },
  "openingBalanceDate": "2026-01-15",
  "includeInNetWorth": true
}
```

```sh
# Interactive: preview, then explicitly type yes or no.
savia account create --input account.json
# Automation: still previews on stderr, but does not prompt.
savia account create --input account.json --yes --output json
# Deliberate retry: use the original key, workspace, and identical body.
savia account create --input account.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input must be a regular UTF-8 JSON object file, at most **64 KiB**.
  Invalid files/shapes fail before any POST, without echoing file contents.
  Required: `name` (1–120 characters), `type` (`cash`, `savings`, `checking`,
  `digital_wallet`, `credit_card`, `loan`, `investment_manual`, `receivable`,
  or `generic`), and uppercase three-letter `currency`. The server checks
  active ISO 4217 codes. Optional: `openingBalance` (only `amountMinor`, a
  signed integer string, and `currency`), `openingBalanceDate` (valid
  `YYYY-MM-DD`), `institution` (up to 120), `maskedNumber` (up to 32),
  `description` (up to 500), and boolean `includeInNetWorth`. Unknown fields
  are rejected; omitted defaults are left to the API.
- Preview always goes to **stderr**, including with `--yes`/`--quiet`, before
  the request: method, path, workspace, payload and idempotency key. Terminal
  controls are escaped; bearer tokens and secret headers are never included.
  Financial input is intentionally visible there: protect captured stderr.
- Without `--yes`, stdin must be a TTY and explicit `yes` is required.
  Refusal, EOF or Ctrl+C during confirmation sends zero writes (exit `130`).
  Noninteractive input without `--yes` fails (exit `2`), after preview.
- Omit `--idempotency-key` to generate a UUID once per invocation. Record the
  displayed key for a deliberate retry. **No automatic retries** occur on
  network, timeout or server errors: the write may already have succeeded.
  Reuse the same key and identical body in the same workspace/API when
  retrying; a changed body can conflict (`409`). A new key is a new operation,
  not a replay guarantee. Replay availability/retention is server-controlled;
  if uncertain, reconcile account state before attempting another operation.
- Success uses the list's table/CSV columns. JSON prints the raw **Account**,
  not an envelope; `--quiet` prints only the created account's ID. Output flags
  never suppress preview or API authorization errors.

### Update account metadata

`savia account update <id> --input metadata.json` sends one authenticated
`PATCH /v1/accounts/{id}` in the selected workspace. The account id must be a
UUID; the token needs `accounts:write`. No lookup GET is performed.

```json
{
  "name": "Everyday",
  "institution": null,
  "includeInNetWorth": false,
  "status": "archived"
}
```

```sh
savia account update 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --input metadata.json
savia account update 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --input metadata.json --if-match 'W/"version-1"' --yes --output json
```

- Input uses the same regular UTF-8 JSON-object file limit of **64 KiB**.
  At least one field is required. Allowed fields: non-null `name` (1–120
  characters); `institution`, `maskedNumber`, and `description` (strings up
  to 120/32/500 characters, or null to clear them); boolean `includeInNetWorth`;
  and `status` (`active` or `archived`). Omitted fields are not sent or defaulted.
  Immutable fields, unknown properties, and `status: "closed"` are rejected.
- Preview always goes to stderr, including with `--yes` and `--quiet`, with
  terminal controls escaped and no token. Interactive confirmation and
  zero-write refusal/EOF/Ctrl+C behavior match create. NonTTY requires `--yes`;
  this flag grants no token privileges.
- Metadata PATCH intentionally sends **no Idempotency-Key**, accepts no
  `--idempotency-key`, and never retries automatically. An uncertain timeout
  or connection failure may follow a successful update; reconcile state before
  deliberately issuing another update. There is no replay guarantee.
- Optional `--if-match` is forwarded without an ETag grammar check or quote
  removal. Supply the API's ETag to detect a stale update (`412`, exit `8`).
  Blank, invalid HTTP-header bytes, and values outside the transport's
  single-byte range are rejected before any request. If-Match is a precondition,
  not idempotency. This command does not print the response ETag.
- The documented successful response is `200` with an Account. Table/CSV use
  the existing account columns; JSON prints that raw Account, and `--quiet`
  prints its ID. API errors retain the shared exit-code mapping.

### Close an account

`savia account close <id>` sends one authenticated, workspace-scoped
`POST /v1/accounts/{id}/close`. It requires a UUID account id and a token with
`accounts:write`. There is **no request body**, JSON content type, `--input`,
or lookup GET. The documented response is `200` with an Account, not `204`.

```sh
# Interactive preview and explicit yes/no confirmation.
savia account close 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
# Automation still previews on stderr; --yes grants no token privileges.
savia account close 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --yes --output json
# Deliberate retry with the original key and optional original precondition.
savia account close 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --yes --idempotency-key 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --if-match 'W/"version-1"'
```

- Preview always prints method/path, workspace, UUID key, and `Body: none`
  to stderr, including with `--yes`/`--quiet`. It escapes terminal controls
  and never prints bearer tokens or secret headers. TTY confirmation requires
  explicit `yes`; refusal, EOF, or Ctrl+C sends no writes. NonTTY requires `--yes`.
- `--idempotency-key <uuid>` supplies a deliberate retry key; otherwise a UUID
  is generated once per invocation and displayed before the write. No automatic
  retry occurs, even after timeout, connection failure, or Retry-After. The
  operation may already have succeeded: reconcile account state before retrying.
  Reuse the original key, account, workspace/API, and optional precondition for
  the same bodyless operation. A new key does not guarantee replay; replay
  availability/retention remains server-controlled.
- Optional `--if-match` uses update's raw-header transport validation, preserving
  ETag quotes without imposing ETag grammar. A stale precondition (`412`) exits
  `8`; the response ETag is not printed. If-Match is not an idempotency key.
- Table/CSV use the existing Account columns, JSON prints the raw Account, and
  `--quiet` prints its ID. The response must match the Account schema; the CLI
  adds no extra `status === closed` restriction or success-status policy.

No other financial commands are implemented by this slice.

## Budget show

`savia budget show <uuid>` makes one authenticated `GET /v1/budgets/{id}`
with `X-Workspace-Id` from `--workspace` or the active workspace config. The
CLI token needs `budgets:read`. An explicit budget UUID is required; there
is no default/current-budget lookup, pagination, query, consent or write.
The command makes one attempt, without automatic retries.

`--output json` preserves the entire validated Budget, including all
allocations, signed integer Money strings (even huge values and leading
zeros), nullable or omitted rollover targets, and original calendar dates.
`--quiet` takes precedence over the output format and prints the returned
budget ID, not necessarily the requested ID. Table and CSV provide a
singleton summary with ID, NAME, METHOD, PERIOD START, PERIOD END, CURRENCY,
and VERSION columns; allocation details are available in raw JSON only.
Summary names escape terminal controls and CSV fields use the existing
quoting rules. No derived utilization, projection, totals, period-order,
positivity or currency-matching business rules are calculated locally.
ETag is not displayed. Budget allocation and fund contribution commands
are not included in this read-only command.

## Budget allocate

`savia budget allocate <uuid> --input <file>` sends exactly one authenticated
`PUT /v1/budgets/{id}/allocations`. The token needs `budgets:write` and the
workspace comes from `--workspace` or active workspace config. There is no
lookup GET, automatic retry, or compensating write.

The input must be a regular file containing a fatal-UTF-8-decoded JSON object,
at most 64 KiB (65,536 bytes). Its only root field is the required `allocations`
array, which may be empty. Each entry requires `categoryId` (UUID), `planned`
(Money), and `rolloverPolicy` (`none`, `surplus`, `deficit`, `both`, `to_savings`,
`to_fund`, or `to_category`). The only optional entry field is
`rolloverTargetId`, a UUID or null. Money has exactly `amountMinor` (a signed
integer string) and `currency` (three uppercase ASCII letters). Extra fields
at any level are rejected. Huge values, negative amounts, leading zeros,
different currencies, and repeated categories are preserved without sums,
normalization, eligibility checks, target-policy rules, or reordering. The
server owns business semantics; the CLI does not infer merge or deletion rules.

```json
{
  "allocations": [
    {
      "categoryId": "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      "planned": { "amountMinor": "-000125000", "currency": "COP" },
      "rolloverPolicy": "to_category",
      "rolloverTargetId": null
    }
  ]
}
```

Supply `--idempotency-key <uuid>` or let the command generate one UUID once.
The same key appears in the preview and request. Optional `--if-match <raw>`
is passed unchanged (including quotes); it must be a nonblank transportable
HTTP field value, without imposing ETag grammar. `budget show` does not accept
this write-only flag.

Before consent or network writes, the command flushes an escaped PUT/path,
workspace, key, and complete raw payload preview to stderr, even with `--yes`
or `--quiet`. A TTY requires explicit `yes`; refusal, EOF, or Ctrl+C cancels
with exit `130` and no request. Noninteractive use requires `--yes` (otherwise
exit `2` with no request). Preview failure cannot authorize a write.

The response must satisfy the existing strict Budget contract. JSON preserves
the complete returned singleton, quiet prints its returned ID, and table/CSV
use the same summary columns as `budget show`. No request/response equality
or financial calculations are imposed. Generic JSON 2xx responses are accepted;
empty 204 and malformed success bodies fail with exit `1`. Missing, expired,
or rejected credentials exit `3` (401 uses the fixed authentication message);
403 exits `6`, 404 exits `7`, 409/412/422 exit `8`, 429 exits `9`, and server
errors exit `10`. Other failures exit `1`, without retrying.

## Fund contribute

`savia fund contribute <uuid> --input <file>` sends one authenticated
`POST /v1/funds/{fundId}/contributions`. The CLI token needs **both**
`transactions:write` and `budgets:write`; authorization remains server-owned,
without local scope grants or credential-scope eligibility checks. The workspace
comes from `--workspace` or active workspace config. `--if-match` is not accepted
and no If-Match header is sent. There is no lookup, automatic retry, or
compensating write, including after a timeout or dropped connection.

The input must be a regular file containing a UTF-8 JSON object of at most
64 KiB (65,536 bytes); invalid UTF-8 is rejected. Exactly three fields are
required: `accountId` (UUID), `amount` (Money), and `occurredAt` (a calendar-valid
date-time with a timezone). The only optional field is `notes`, null or a string
of at most 500 Unicode code points. Money contains exactly `amountMinor` (a
signed integer string) and `currency` (three uppercase ASCII letters). Extra
fields are rejected. Signed zero, huge amounts, leading zeros, timestamp offsets,
and omitted or nullable notes are preserved without financial calculations,
positivity rules, currency eligibility, or fund/account eligibility checks.

For example, save this as `contribution.json`:

```json
{
  "accountId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "amount": { "amountMinor": "-000125000", "currency": "COP" },
  "occurredAt": "2024-02-29T23:45:01.123456-05:00",
  "notes": null
}
```

```sh
savia fund contribute 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input contribution.json --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --yes --output json
```

Supply `--idempotency-key <uuid>` or let the command generate one UUID once.
The command flushes an escaped POST/path, workspace, key, and payload preview
to stderr before consent or a write, even with `--yes` or `--quiet`. A TTY
requires explicit `yes`; refusal, EOF, or Ctrl+C cancels with exit `130` and
no request. Noninteractive use requires `--yes` (otherwise exit `2` with no
request). The preview and request use the same key. If you deliberately repeat
an operation, retain and explicitly reuse its key rather than silently creating
a new one; the CLI does not automatically resend or promise backend replay or
atomicity behavior. Preview failure cannot authorize a write. Local config and
credentials are not changed.

The response is a bare, strict Transaction, not an envelope. Any valid Transaction
type is accepted without enforcing request/response equality. JSON preserves the
complete returned transaction; quiet prints its returned ID. Table and CSV use
the existing transaction columns and localized Money formatting, preserve the
returned timestamp, and escape display controls. Generic valid JSON 2xx responses
are accepted, including 200 and 202; empty 204 or malformed success bodies exit
`1`. Missing workspace exits `1`, invalid invocation/input exits `2`, missing,
expired, or rejected credentials exit `3` (401 uses the fixed authentication
message), and HTTP errors use the [shared exit-code table](output.md#exit-codes). No failure is
automatically retried.
