# Savia CLI

Local executable and thin client of the Savia API; it does not provide finance, authentication, identity, workspace, SDK, or remote-data behavior.

## Install

```sh
pnpm add -g savia-cli
```

## Commands

`savia --help` prints:

```text
Savia CLI

Usage:
  savia --help
  savia --version
  savia doctor
  savia api ping

Commands:
  doctor    Show local runtime diagnostics.
  api ping  Check API connectivity (GET /health).
```

`savia --version` prints `savia 0.1.0`.

`savia doctor` prints local, network-free diagnostics:

```text
node: <process.version>
platform: <process.platform>
arch: <process.arch>
network: disabled
```

`savia api ping` calls `GET /health` on the Savia API and prints:

```text
status: ok
time: <ISO 8601 timestamp>
```

On failure it prints a single `Error: ...` line to stderr and exits non-zero.
This covers a malformed API response, a network/timeout failure, and a
`application/problem+json` error from the API (its `title`, `code`, and, when
present, `detail` are shown).

Only `--help`, `--version`, `doctor`, and `api ping` succeed. Other
invocations print the generic usage error to stderr and exit `2`; internal
failures print a generic error and exit `1`. Successful commands exit `0`
with no stderr.

## Environment variables

- `SAVIA_API_URL` — overrides the Savia API base URL. Must be an absolute
  `http` or `https` URL; `http` is only accepted against a loopback host
  (`127.0.0.1`, `::1`, `localhost`), which is what the test suite uses to
  point the CLI at an in-process fake API. Defaults to the production API
  (`https://api.savia.app`).
- `SAVIA_API_TIMEOUT_MS` — overrides the default 30 second request timeout,
  in milliseconds. Must be an integer between `1` and `300000` (5 minutes)
  inclusive; anything else (`0`, negative, non-numeric, fractional, or over
  the ceiling) is an invocation error. Mainly useful for tests; a `--timeout`
  flag is planned once the shared output/flags layer lands.
