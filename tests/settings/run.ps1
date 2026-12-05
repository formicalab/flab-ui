#Requires -Version 7.0
<#
.SYNOPSIS
Tests the System settings page without changing the router's configuration.

.DESCRIPTION
1. Unit tests: the page model (the option table, validation, the change plan, the zone table) and, from the
   network suite, the configuration-change helpers (staging, apply with rollback, the session ACL check).
   They need no router.
2. The backend: the repository's flab.system.uc runs its restore check (backup_inspect, and backup_restore for the
   archives it refuses) on the router against crafted archives (symlinks, hard links, devices, absolute and `..`
   paths, files outside the backup directories, one that replaces etc/shadow, ...). The check runs the router's own
   tar and gzip; backup_restore is never called for an accepted archive, so nothing is restored and the router does
   not reboot. The archives live in a private folder below /tmp/flab-backup for the length of each call.
3. With -Browser, opens the deployed UI in Edge with a temporary rpcd session (tests/TestSession.ps1). The page
   first reads the router's own /etc/config/system, and any write it tried would be blocked and fail the test.
   Then a stateful mock of rpcd's `uci` object, the clock, NTP client and backup methods takes over and the editing,
   backup download, upload review and confirmed restore flow
   (validation, review, save, a change the router does not keep, a late confirmation, an expired session, a login
   without write access) is exercised without touching /etc/config/system.

The backend step needs ssh/scp access to the router and Node.js. -Browser needs ssh access to the router, the deployed UI
(tools/package.ps1 -Action Deploy), Node.js, and installs
playwright-core into a temporary work folder. The router session and the work folder are removed afterwards.

.PARAMETER Router
SSH destination of the router.

.PARAMETER Url
Base URL of the deployed UI (used by -Browser).

.PARAMETER Browser
Also run the browser test.
#>
[CmdletBinding()]
param(
    [string]$Router = 'root@openwrt.lab.formicalab.casa',
    [string]$Url = 'https://openwrt.lab.formicalab.casa/flab/',
    [switch]$Browser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

#region Setup
$here = $PSScriptRoot
. (Join-Path $here '..\TestSession.ps1')
$sid = $null
$root = (Resolve-Path (Join-Path $here '..\..')).Path
$plugin = Join-Path $root 'rpcd\ucode\flab.system.uc'
$libs = Join-Path $root 'rpcd\lib\flab'
$work = Join-Path ([IO.Path]::GetTempPath()) 'flab-settings-test'
$remote = '/tmp/flab-settings-test'
#endregion

#region Run
try {
    Write-Host '1/3 Unit tests: page model and zone table, configuration-change helpers'
    Invoke-Native 'node' @((Join-Path $here 'model.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here '..\network\uci.test.mjs'))

    Write-Host '2/3 Backend: flab.system restore check against crafted archives (nothing is restored)'
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory $work -Force | Out-Null
    Invoke-Native 'node' @((Join-Path $here 'backup-mkfx.mjs'), (Join-Path $work 'fx'))
    Invoke-Native 'ssh' @($Router, "rm -rf $remote; mkdir -p $remote")
    Invoke-Native 'scp' @('-O', '-r', $libs, $plugin, (Join-Path $here 'backup-harness.uc'), (Join-Path $work 'fx'), "${Router}:$remote/")
    # The plugin as a Windows checkout deploys it: with CRLF line endings. BusyBox sh rejects CRLF, so the script is LF only.
    $script = @'
set -e
cd @REMOTE@
tr -d '\r' < flab.system.uc > p.uc; tr -d '\r' < backup-harness.uc > h.uc
for f in flab/*.uc; do tr -d '\r' < $f > $f.l && mv $f.l $f; done
FLAB_PLUGIN=@REMOTE@/p.uc FLAB_ARCHIVES=@REMOTE@/fx ucode -L "@REMOTE@/*.uc" h.uc > out.json 2> err.txt || { cat err.txt; exit 1; }
if [ -s err.txt ]; then cat err.txt; exit 1; fi
'@ -replace '@REMOTE@', $remote -replace "`r`n", "`n"
    Invoke-Native 'ssh' @($Router, $script)
    Invoke-Native 'scp' @('-O', "${Router}:$remote/out.json", (Join-Path $work 'out.json'))
    Invoke-Native 'node' @((Join-Path $here 'backup-assert.mjs'), (Join-Path $work 'out.json'))

    if ($Browser) {
        Write-Host '3/3 Browser test'
        Remove-Item (Join-Path $work '*') -Recurse -Force -ErrorAction SilentlyContinue
        Copy-Item (Join-Path $here 'live.mjs') $work
        Push-Location $work
        try {
            Invoke-Native 'npm' @('init', '-y', '--silent')
            Invoke-Native 'npm' @('install', '--silent', 'playwright-core')
            $session = New-TestSession -Router $Router
            $sid = $session.Sid
            $env:FLAB_URL = $Url
            $env:FLAB_SID = $sid
            $env:FLAB_ACLS = $session.Acls
            Invoke-Native 'node' @('live.mjs')
        }
        finally {
            Pop-Location
        }
    }
}
finally {
    Remove-TestSession -Router $Router -Sid $sid
    Remove-RemotePath -Router $Router -Paths $remote
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
#endregion
