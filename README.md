# Savia CLI

Local executable and toolchain foundation; it does not provide finance, network, API, authentication, identity, workspace, SDK, or remote-data behavior.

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

Commands:
  doctor  Show local runtime diagnostics.
```

`savia --version` prints `savia 0.1.0`.

`savia doctor` prints:

```text
node: <process.version>
platform: <process.platform>
arch: <process.arch>
network: disabled
```

Only `--help`, `--version`, and `doctor` succeed. Other invocations print the generic usage error to stderr and exit `2`; internal failures print a generic error and exit `1`. Successful commands exit `0` with no stderr.
