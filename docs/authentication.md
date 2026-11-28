# Authentication and credentials

[Command reference](commands.md) · [Configuration](configuration.md)

`savia` never accepts a token as a command-line argument, never prints one,
and never includes one in an error message.

Credentials are stored per API base URL (D4), so switching `api_url` (or
`SAVIA_API_URL`) never mixes up tokens between environments. The storage
backend is chosen at runtime and never depends on an npm package:

- **Linux** — GNOME Keyring / libsecret via `secret-tool`, when it is on
  `PATH`. The token is written to `secret-tool`'s stdin, never its argv.
- **Windows** — Windows Credential Manager via a small PowerShell script
  (P/Invoke against `advapi32.dll`), when `powershell.exe`/`pwsh` is on
  `PATH`. The token travels on the child process's stdin, never argv or an
  environment variable. Linux tests use a fake PowerShell to check exit-code
  handling; native Windows Credential Manager and P/Invoke remain unverified.
  A missing credential is reported as not authenticated; a keychain read or
  PowerShell failure is reported as an error instead.
- **macOS** — not implemented. `security add-generic-password -w` reads its
  value from `/dev/tty` when no value is given (never stdin), and otherwise
  requires the token as a literal argument that any process owned by the
  same user can read via `ps`. The `security -i` batch mode has not been
  verified to keep secrets out of exposed command text and is not used.
  Automatic backend selection falls back to the file store below; explicitly
  requesting the keychain fails.
- **Fallback (any platform)** — an unencrypted `credentials.json` file next
  to `config.json` (same directory, `0600`, atomic write). Used whenever no
  OS keychain tool is available; a `Warning: ...` line is printed to stderr
  the first time a command *stores* a token that way (never on a read,
  never on `auth logout` -- deleting a credential never stores anything
  unencrypted -- and never when the file backend was chosen explicitly).

`SAVIA_CREDENTIAL_STORE=keychain|file` overrides backend selection.
`keychain` fails clearly if no keychain backend exists on this platform
instead of silently falling back. Keychain failures show the helper's exit
status and, when available, the first nonempty line that does not contain a
credential token.

Commands:

- `savia auth status` — prints whether the CLI is authenticated (the
  backend holding the token, its expiry and scopes, and the API base URL),
  then calls `GET /v1/me` to confirm the token still works and prints the
  confirmed profile. A locally expired stored token is reported without a
  network call. Exits `3` (not `1`) whenever the CLI is not authenticated:
  nothing stored, a locally expired token, or a live `401` from the API.
- `savia auth logout` — removes the stored credential for the current API
  base URL. Idempotent (logging out twice, or with nothing stored, still
  exits `0`). If reading the credential fails but deletion succeeds, the CLI
  prints `Logged out`, not `Already logged out`, because it could not confirm
  the credential was absent. The [Savia API contract](https://github.com/diegnghtmr/savia-backend/blob/main/openapi/savia.openapi.yaml) has no CLI-token revocation
  endpoint today (only AI credentials, workspace invitations, and MCP
  grants have one), so this only ever deletes the local credential.
- `savia auth login [--scope <scope>]...` — OAuth-style device
  authorization (ADR-0019): starts a device authorization
  (`POST /v1/cli/device/authorize`), prints the verification URL and user
  code to stderr, then polls `POST /v1/cli/device/token` at the
  server-given interval until it succeeds, is denied, expires, or the
  device code's own expiry elapses locally (this CLI's fallback stop
  condition, since the current backend answers pending, denied and
  expired identically). On
  success the token is stored like any other credential (D4), keyed by
  the current API base URL. `--no-browser` is this command's only
  behavior: it never opens a browser, so there is no flag for it.
  Ctrl+C cancels cleanly (exit `130`, nothing stored). The device code and
  the token itself are never printed; only the user code and verification
  URL are shown. `--scope` is repeatable and validated against the nine
  `SaviaScope` values in the [API contract](https://github.com/diegnghtmr/savia-backend/blob/main/openapi/savia.openapi.yaml); with none given, it
  requests the four read scopes (`accounts:read`, `transactions:read`,
  `budgets:read`, `reports:read`) rather than the contract's own default
  of no scopes at all. Transient polling failures back off without shortening
  the current interval, including one raised by `slow_down` or `Retry-After`.
  If the next poll would be after expiry, the CLI stops at the expiry deadline
  with exit `5` rather than waiting out the full interval.

Unrecognized commands print a usage error to stderr and exit `2`. Recognized
commands may return their own validation errors; `auth login` exits `1` for
invalid local flags or scope values. See the [exit-code table](output.md#exit-codes).
