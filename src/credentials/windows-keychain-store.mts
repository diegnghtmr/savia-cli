import { KeychainCommandError } from "./errors.mjs";
import { runProcess } from "./process-runner.mjs";
import type { CredentialStore } from "./store.mjs";
import { parseStoredCredentialRecord, type StoredCredential } from "./token.mjs";

/**
 * Windows Credential Manager (a "Generic" credential), driven through a
 * fixed PowerShell script via P/Invoke (advapi32 CredWrite/CredRead/
 * CredDelete) -- there is no built-in `cmdkey`-style command that can both
 * store and retrieve an arbitrary secret blob without another dependency.
 * The action and account (a URL, not a secret) travel as environment
 * variables so the script text itself never needs runtime interpolation;
 * the credential itself -- the StoredCredential record, JSON-serialized,
 * same convention as the Linux backend -- is written only to the child's
 * stdin, never to argv or an environment variable.
 *
 * UNVERIFIED IN CI: this repository's CI runs on Linux only, so this script
 * has not been executed against a real Windows Credential Manager. The
 * CREDENTIAL struct layout and P/Invoke signatures follow the standard,
 * long-stable Win32 API shape; manual verification on Windows is
 * recommended before relying on it in production.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$Action = $env:SAVIA_CRED_ACTION
$Account = $env:SAVIA_CRED_ACCOUNT
$Target = "savia-cli:$Account"
$CRED_TYPE_GENERIC = 1
$CRED_PERSIST_LOCAL_MACHINE = 2
$ERROR_NOT_FOUND = 1168

$sig = @'
using System;
using System.Runtime.InteropServices;
public static class SaviaCliCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags;
    public int Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist;
    public int AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, int type, int flags, out IntPtr credentialPtr);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr buffer);
}
'@
Add-Type -TypeDefinition $sig -ErrorAction Stop

switch ($Action) {
  'set' {
    $secret = [Console]::In.ReadToEnd()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($secret)
    $blob = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
    try {
      [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blob, $bytes.Length)
      $cred = New-Object SaviaCliCred+CREDENTIAL
      $cred.Type = $CRED_TYPE_GENERIC
      $cred.TargetName = $Target
      $cred.CredentialBlobSize = $bytes.Length
      $cred.CredentialBlob = $blob
      $cred.Persist = $CRED_PERSIST_LOCAL_MACHINE
      $cred.UserName = 'savia-cli'
      if (-not [SaviaCliCred]::CredWrite([ref]$cred, 0)) {
        Write-Error "CredWrite failed with error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
        exit 1
      }
    } finally {
      [Runtime.InteropServices.Marshal]::FreeHGlobal($blob)
    }
  }
  'get' {
    $ptr = [IntPtr]::Zero
    if (-not [SaviaCliCred]::CredRead($Target, $CRED_TYPE_GENERIC, 0, [ref]$ptr)) {
      $lastError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      if ($lastError -eq $ERROR_NOT_FOUND) {
        exit 1
      }
      Write-Error "CredRead failed with error $lastError"
      exit 2
    }
    try {
      $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][SaviaCliCred+CREDENTIAL])
      $bytes = New-Object byte[] $cred.CredentialBlobSize
      [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
      [Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($bytes))
    } finally {
      [SaviaCliCred]::CredFree($ptr)
    }
  }
  'delete' {
    if (-not [SaviaCliCred]::CredDelete($Target, $CRED_TYPE_GENERIC, 0)) {
      $lastError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      if ($lastError -ne $ERROR_NOT_FOUND) {
        Write-Error "CredDelete failed with error $lastError"
        exit 1
      }
    }
  }
  default {
    Write-Error "unknown action: $Action"
    exit 1
  }
}
`;

const STORE_NAME = "Windows Credential Manager";
// The script's own exit convention (see the `get`/`delete` PowerShell
// branches above): 0 is success, 1 is "no matching credential" for `get`
// and `delete` alike, and anything else (2 for `get`, 1 for `set`/`delete`
// paired with a Write-Error) is a genuine failure.
const NOT_FOUND_EXIT_STATUS = 1;

function fail(action: string, detail: string): never {
  throw new KeychainCommandError(STORE_NAME, action, detail);
}

function commandFailureDetail(status: number, stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed.length > 0 ? `exit ${status}: ${trimmed}` : `exit ${status}`;
}

function run(
  executable: string,
  action: "set" | "get" | "delete",
  account: string,
  env: NodeJS.ProcessEnv,
  stdin?: string,
) {
  return runProcess(executable, ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], {
    env: { ...env, SAVIA_CRED_ACTION: action, SAVIA_CRED_ACCOUNT: account },
    stdin,
  });
}

/**
 * `executable` is the PowerShell binary name that src/credentials/resolve-store.mts
 * actually found on PATH (`powershell.exe`, `pwsh.exe`, or `pwsh`) -- this
 * backend must spawn that exact name, never a different one it merely
 * detected as a stand-in (item 4).
 */
export function createWindowsKeychainStore(env: NodeJS.ProcessEnv, executable: string): CredentialStore {
  return {
    name: "keychain (Windows Credential Manager)",
    async get(account) {
      const result = await run(executable, "get", account, env);
      if (result.status === NOT_FOUND_EXIT_STATUS) return undefined;
      if (result.status !== 0) fail("get", commandFailureDetail(result.status, result.stderr));
      return parseStoredCredentialRecord(result.stdout, (reason) =>
        fail("get", `stored record is corrupt (${reason})`),
      );
    },
    async set(account, credential: StoredCredential) {
      const result = await run(executable, "set", account, env, JSON.stringify(credential));
      if (result.status !== 0) fail("set", commandFailureDetail(result.status, result.stderr));
    },
    async delete(account) {
      const result = await run(executable, "delete", account, env);
      // The script's `delete` branch already exits 0 both when it removed a
      // credential and when none existed (ERROR_NOT_FOUND); only another
      // exit status here is a genuine failure.
      if (result.status !== 0) fail("delete", commandFailureDetail(result.status, result.stderr));
    },
  };
}
