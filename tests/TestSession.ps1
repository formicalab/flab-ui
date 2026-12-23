#Requires -Version 7.0
<#
.SYNOPSIS
Helpers for the browser tests: a temporary rpcd session that needs no password and holds what root holds.

.DESCRIPTION
The UI signs in with the router's root login. rpcd gives root read and write '*', which means every ACL group
installed on the router, so what root may call is exactly what the ACL fragments (rpcd/acl.d) grant. The browser
tests must not need root's password, so they create a session on the router over ssh and grant it the permissions
declared in the checkout's fragments. This does not verify installed ACL files or the router's login configuration.
The session id and the ACLs go to the browser, which stores them as a real sign-in does.
The session lives in rpcd's memory and is destroyed when the test ends. Dot-source this file from a run.ps1; it also
provides Invoke-Native, which every run.ps1 uses.
#>

#region Shared helpers
function Invoke-Native {
    <#
    .SYNOPSIS
    Runs a native command and throws on a nonzero exit code.
    .DESCRIPTION
    Arguments are passed as an array so options such as scp's -O are not parsed as PowerShell parameters. A failed
    connection is tried again, up to three more times: with several suites running, dropbear refuses a new connection
    while too many others are still signing in. ssh (also through cmd) then ends with 255; scp -O only says 1, so any
    failed copy is repeated (copying twice does no harm).
    .PARAMETER Command
    Executable name.
    .PARAMETER Arguments
    Argument array passed to the executable.
    #>
    param([string]$Command, [string[]]$Arguments)

    for ($attempt = 1; ; $attempt++) {
        & $Command @Arguments
        $refused = ($Command -eq 'scp' -and $LASTEXITCODE -ne 0) -or ($Command -in 'ssh', 'cmd' -and $LASTEXITCODE -eq 255)
        if (-not $refused -or $attempt -ge 4) { break }
        Start-Sleep -Seconds $attempt
    }
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE" }
}
#endregion

#region Test session
function New-TestSession {
    <#
    .SYNOPSIS
    Creates a temporary rpcd session holding the permissions of the repository's ACL fragments.
    .DESCRIPTION
    Returns an object with Sid (the session id) and Acls (the ACLs as JSON, in the shape rpcd returns at sign-in:
    { ubus: { object: [methods] }, uci: { config: [read, write] }, file: { path: [read, write] } }).
    .PARAMETER Router
    SSH destination of the router.
    #>
    param(
        [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._@:%\[\]-]*$')][string]$Router
    )

    # Reuse a parent orchestrator's session (tests/run-all.ps1) when provided, avoiding per-suite SSH handshakes.
    if ($env:FLAB_SHARED_SID -and $env:FLAB_SHARED_ACLS) {
        return [pscustomobject]@{ Sid = $env:FLAB_SHARED_SID; Acls = $env:FLAB_SHARED_ACLS }
    }

    # Merge every group of every fragment, read and write alike.
    $ubus = @{}
    $uci = @{}
    $files = @{}
    foreach ($file in Get-ChildItem (Join-Path $PSScriptRoot '..\rpcd\acl.d') -Filter *.json) {
        $groups = Get-Content $file.FullName -Raw | ConvertFrom-Json -AsHashtable
        foreach ($group in $groups.Values) {
            foreach ($mode in 'read', 'write') {
                $section = $group[$mode]
                if (-not $section) { continue }
                foreach ($object in @($section['ubus']?.Keys).Where({ $_ })) {
                    if (-not $ubus.ContainsKey($object)) { $ubus[$object] = [System.Collections.Generic.HashSet[string]]::new() }
                    foreach ($method in $section['ubus'][$object]) { [void]$ubus[$object].Add($method) }
                }
                foreach ($config in @($section['uci'])) {
                    if (-not $config) { continue }
                    if (-not $uci.ContainsKey($config)) { $uci[$config] = [System.Collections.Generic.HashSet[string]]::new() }
                    [void]$uci[$config].Add($mode)
                }
                foreach ($path in @($section['file']?.Keys).Where({ $_ })) {
                    if (-not $files.ContainsKey($path)) { $files[$path] = [System.Collections.Generic.HashSet[string]]::new() }
                    foreach ($access in $section['file'][$path]) { [void]$files[$path].Add($access) }
                }
            }
        }
    }

    # rpcd takes the grants as [object, function] pairs for the ubus scope, [config, access] for the uci scope and
    # [path pattern, access] for the file scope. Execute session create and all three grants in one SSH round-trip.
    $ubusPairs = [System.Collections.Generic.List[object]]::new()
    foreach ($object in $ubus.Keys) { foreach ($method in $ubus[$object]) { $ubusPairs.Add([object[]]@($object, $method)) } }
    $uciPairs = [System.Collections.Generic.List[object]]::new()
    foreach ($config in $uci.Keys) { foreach ($mode in $uci[$config]) { $uciPairs.Add([object[]]@($config, $mode)) } }
    $filePairs = [System.Collections.Generic.List[object]]::new()
    foreach ($path in $files.Keys) { foreach ($access in $files[$path]) { $filePairs.Add([object[]]@($path, $access)) } }

    $ubusJson = ConvertTo-Json -InputObject @($ubusPairs) -Compress -Depth 5
    $uciJson = ConvertTo-Json -InputObject @($uciPairs) -Compress -Depth 5
    $fileJson = ConvertTo-Json -InputObject @($filePairs) -Compress -Depth 5
    # End with a comment line so BusyBox sh ignores any trailing CR appended by PowerShell stdin piping.
    $remoteScript = @"
set -e
sid=`$(ubus call session create '{"timeout":1800}' | jsonfilter -e '@.ubus_rpc_session')
[ -n "`$sid" ] || exit 1
grant() {
  scope="`$1"
  objs=`$(cat)
  ubus call session grant "{\"ubus_rpc_session\":\"`$sid\",\"scope\":\"`$scope\",\"objects\":`$objs}" >/dev/null || {
    ubus call session destroy "{\"ubus_rpc_session\":\"`$sid\"}" >/dev/null 2>&1
    exit 2
  }
}
grant ubus <<'FLAB_EOF'
$ubusJson
FLAB_EOF
grant uci <<'FLAB_EOF'
$uciJson
FLAB_EOF
grant file <<'FLAB_EOF'
$fileJson
FLAB_EOF
printf '%s\n' "`$sid"
# end
"@ -replace "`r`n", "`n"

    $created = $remoteScript | ssh $Router 'sh'
    $sid = "$created".Trim()
    if ($LASTEXITCODE -ne 0 -or $sid -notmatch '^[0-9a-f]{32}$') {
        throw 'Could not create and grant a test session on the router.'
    }

    $acls = [ordered]@{
        ubus = [ordered]@{}
        uci  = [ordered]@{}
        file = [ordered]@{}
    }
    foreach ($object in ($ubus.Keys | Sort-Object)) { $acls.ubus[$object] = @($ubus[$object] | Sort-Object) }
    foreach ($config in ($uci.Keys | Sort-Object)) { $acls.uci[$config] = @($uci[$config] | Sort-Object) }
    foreach ($path in ($files.Keys | Sort-Object)) { $acls.file[$path] = @($files[$path] | Sort-Object) }
    [pscustomobject]@{ Sid = $sid; Acls = ($acls | ConvertTo-Json -Compress -Depth 5) }
}

function Remove-TestSession {
    <#
    .SYNOPSIS
    Destroys a session made by New-TestSession; never throws.
    .PARAMETER Router
    SSH destination of the router.
    .PARAMETER Sid
    The session id.
    #>
    param(
        [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._@:%\[\]-]*$')][string]$Router,
        [ValidatePattern('^([0-9a-f]{32})?$')][string]$Sid
    )

    if ($Sid -and $Sid -ne $env:FLAB_SHARED_SID) {
        ssh $Router "ubus call session destroy '{`"ubus_rpc_session`":`"$Sid`"}'" 2>$null | Out-Null
    }
}

function Remove-RemotePath {
    <#
    .SYNOPSIS
    Removes temporary /tmp paths on the router and warns if SSH cleanup fails.
    .DESCRIPTION
    Intended for finally blocks so remote cleanup failures are visible without masking an earlier test exception.
    .PARAMETER Router
    SSH destination of the router.
    .PARAMETER Paths
    One or more /tmp paths to remove.
    #>
    param(
        [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._@:%\[\]-]*$')][string]$Router,
        [Parameter(Mandatory)][ValidatePattern('^/tmp/[A-Za-z0-9._-]+$')][string[]]$Paths
    )

    $err = ssh $Router ("rm -rf " + ($Paths -join ' ')) 2>&1
    if ($LASTEXITCODE -ne 0) { Write-Warning "Remote cleanup on $Router failed (exit $LASTEXITCODE): $err" }
}

function Copy-ToRouter {
    <#
    .SYNOPSIS
    Uploads files or directories from a local base directory to a /tmp directory on the router in one SSH tar stream.
    .DESCRIPTION
    Avoids per-file round-trip latency of legacy `scp -O -r` when transferring many small fixture files.
    .PARAMETER Router
    SSH destination of the router.
    .PARAMETER SourceDir
    Local directory whose entries are archived.
    .PARAMETER Items
    One or more relative file or directory names inside SourceDir.
    .PARAMETER RemoteDir
    Destination directory under /tmp on the router (created if missing).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._@:%\[\]-]*$')][string]$Router,
        [Parameter(Mandatory)][string]$SourceDir,
        [Parameter(Mandatory)][string[]]$Items,
        [Parameter(Mandatory)][ValidatePattern('^/tmp/[A-Za-z0-9._/-]+$')][string]$RemoteDir
    )

    for ($attempt = 1; ; $attempt++) {
        & tar -cf - -C $SourceDir @Items | & ssh $Router "mkdir -p '$RemoteDir' && tar -xf - -C '$RemoteDir'"
        if ($LASTEXITCODE -ne 255 -or $attempt -ge 3) { break }
        Start-Sleep -Seconds $attempt
    }
    if ($LASTEXITCODE -ne 0) { throw "Copy-ToRouter failed (exit $LASTEXITCODE) for ${Router}:$RemoteDir" }
}

function Copy-FromRouter {
    <#
    .SYNOPSIS
    Downloads matching files from a /tmp directory on the router in a single SSH tar stream.
    .DESCRIPTION
    Replaces per-file `scp -O` loops with one `tar -cf -` over SSH piped into local `tar -xf -`.
    .PARAMETER Router
    SSH destination of the router.
    .PARAMETER RemoteDir
    Remote directory under /tmp.
    .PARAMETER Pattern
    POSIX shell glob(s) relative to RemoteDir (for example 'out-*.json').
    .PARAMETER Destination
    Local directory to extract into.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._@:%\[\]-]*$')][string]$Router,
        [Parameter(Mandatory)][ValidatePattern('^/tmp/[A-Za-z0-9._/-]+$')][string]$RemoteDir,
        [Parameter(Mandatory)][string]$Pattern,
        [Parameter(Mandatory)][string]$Destination
    )

    New-Item -ItemType Directory $Destination -Force | Out-Null
    for ($attempt = 1; ; $attempt++) {
        & ssh $Router "cd '$RemoteDir' && tar -cf - $Pattern" | & tar -xf - -C $Destination
        if ($LASTEXITCODE -eq 0 -or $attempt -ge 3) { break }
        Start-Sleep -Seconds $attempt
    }
    if ($LASTEXITCODE -ne 0) { throw "Copy-FromRouter failed (exit $LASTEXITCODE) for ${Router}:$RemoteDir/$Pattern" }
}
#endregion

#region Playwright cache
function Get-PlaywrightLoader {
    <#
    .SYNOPSIS
    Ensures playwright-core is installed once in a shared cache directory and returns a file:// URL for its ESM loader.
    .DESCRIPTION
    Avoids running `npm install playwright-core` in a throwaway folder on every browser test run. The loader registers
    a synchronous Node ESM resolve hook so any `live.mjs` can `import 'playwright-core'` directly from the cache.
    Uses a cross-process mutex so concurrent test suites do not race during the initial install.
    #>
    [CmdletBinding()]
    param()

    $base = if ($env:FLAB_PW_CACHE) {
        $env:FLAB_PW_CACHE
    } elseif ($env:LOCALAPPDATA) {
        Join-Path $env:LOCALAPPDATA 'flab-ui-playwright'
    } else {
        Join-Path ([IO.Path]::GetTempPath()) 'flab-ui-playwright'
    }

    $pkgMarker = Join-Path $base 'node_modules\playwright-core\package.json'
    $loaderPath = Join-Path $base 'loader.mjs'
    $loaderCode = @'
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const parentURL = pathToFileURL(path.join(here, 'package.json')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'playwright-core' || specifier.startsWith('playwright-core/')) {
      return nextResolve(specifier, { ...context, parentURL });
    }
    return nextResolve(specifier, context);
  },
});
'@

    $loaderStale = (-not (Test-Path $loaderPath)) -or ((Get-Content -Path $loaderPath -Raw) -ne $loaderCode)
    if (-not (Test-Path $pkgMarker) -or $loaderStale) {
        $mutex = [System.Threading.Mutex]::new($false, 'flab-ui-playwright-cache')
        $acquired = $false
        try {
            $acquired = $mutex.WaitOne([TimeSpan]::FromMinutes(5))
            if (-not $acquired) { throw 'Timed out waiting for Playwright cache lock.' }
            if (-not (Test-Path $pkgMarker)) {
                New-Item -ItemType Directory $base -Force | Out-Null
                if (-not (Test-Path (Join-Path $base 'package.json'))) {
                    Set-Content -Path (Join-Path $base 'package.json') -Value '{"private":true}' -Encoding utf8
                }
                Push-Location $base
                try {
                    Invoke-Native 'npm' @('install', '--silent', '--no-audit', '--no-fund', 'playwright-core')
                }
                finally {
                    Pop-Location
                }
            }
            if ((-not (Test-Path $loaderPath)) -or ((Get-Content -Path $loaderPath -Raw) -ne $loaderCode)) {
                Set-Content -Path $loaderPath -Value $loaderCode -Encoding utf8 -NoNewline
            }
        }
        finally {
            if ($acquired) { $mutex.ReleaseMutex() }
            $mutex.Dispose()
        }
    }

    return ([Uri]$loaderPath).AbsoluteUri
}

function Invoke-PlaywrightNode {
    <#
    .SYNOPSIS
    Runs a Node.js browser test script with the cached playwright-core ESM loader.
    .PARAMETER Script
    Path to the .mjs script (typically live.mjs).
    .PARAMETER Arguments
    Optional additional arguments passed after the script path.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Script,
        [string[]]$Arguments = @()
    )

    $loader = Get-PlaywrightLoader
    Invoke-Native 'node' (@('--import', $loader, $Script) + $Arguments)
}
#endregion
