#Requires -Version 7.0
<#
.SYNOPSIS
Tests the flab.asterisk plugin against captured and synthetic Asterisk states without touching the PBX.

.DESCRIPTION
1. Runs the pure model tests of the Asterisk page (dialplan matching, routing map, PJSIP view model); no router needed.
2. Captures the real CLI output, configuration files and log tail the plugin reads, using the plugin's own FLAB_RECORD seam. Everything it
   runs on the router is read only (`asterisk -rx 'show ...'` commands and file reads).
3. Derives synthetic scenarios from the capture: Asterisk unreachable, stopped, disabled or not installed, a rejected registration, a call
   in progress, no PJSIP, a configuration file changed after the last reload, a fresh error in the log, many endpoints, and secrets in
   every place the plugin reads.
4. Runs the repository's flab.asterisk.uc on the router against every scenario (FLAB_FIXTURES) and asserts the JSON.

Needs ssh/scp access to a router with Asterisk, and Node.js. Everything it creates on the router (/tmp/flab-asterisk-test) and locally is
removed afterwards. The secrets of the captured router stay only in the temporary folders.

.PARAMETER Router
SSH destination of the router.

.PARAMETER Url
Base URL of the deployed UI (used by -Browser).

.PARAMETER Browser
Also drive the deployed page in Edge with the scenarios (live.mjs). Needs the page deployed (tools/package.ps1 -Action Sync -Backend) and
installs playwright-core into the temporary work folder.

.PARAMETER Keep
Leave the work folders (local and on the router) in place, for debugging a failing scenario.
#>
[CmdletBinding()]
param(
    [string]$Router = 'root@openwrt.lab.formicalab.casa',
    [string]$Url = 'https://openwrt.lab.formicalab.casa/flab/',
    [switch]$Browser,
    [switch]$Keep
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
. (Join-Path $here '..\TestSession.ps1')
$sid = $null
$root = (Resolve-Path (Join-Path $here '..\..')).Path
$plugin = Join-Path $root 'rpcd\ucode\flab.asterisk.uc'
$libs = Join-Path $root 'rpcd\lib\flab'
$work = Join-Path ([IO.Path]::GetTempPath()) 'flab-asterisk-test'
$remote = '/tmp/flab-asterisk-test'
$scenarios = 'base', 'unreachable', 'stopped', 'disabled', 'notinstalled', 'regfail', 'calls', 'nopjsip', 'changed', 'recenterr', 'benignerr', 'nocdr', 'many', 'secrets'
# Output name -> method and JSON arguments, run for every scenario unless listed in $baseOnly.
$methods = [ordered]@{
    'status'            = @('status', '{}')
    'pjsip'             = @('pjsip', '{}')
    'dialplan'          = @('dialplan', '{}')
    'config'            = @('config', '{}')
    'config.pjsip'      = @('config', '{"file":"pjsip.conf"}')
    'config.extensions' = @('config', '{"file":"extensions.conf"}')
    'config.voicemail'  = @('config', '{"file":"voicemail.conf"}')
    'endpoint'          = @('endpoint', '{"name":"Vodafone"}')
    'calls'             = @('calls', '{}')
    'active'            = @('active', '{}')
    'reload.core'       = @('reload', '{"what":"core"}')
    'reload.pjsip'      = @('reload', '{"what":"pjsip"}')
}
$baseOnly = [ordered]@{
    'reload.dialplan' = @('reload', '{"what":"dialplan"}')
    'reload.bad'      = @('reload', '{"what":"core; reboot"}')
    'reload.none'     = @('reload', '{}')
    'resolve.ok'      = @('resolve', '{"context":"from-internal","exten":"6000"}')
    'resolve.none'    = @('resolve', '{"context":"from-pstn","exten":"99999"}')
    'resolve.badctx'  = @('resolve', '{"context":"x\u0027; reboot; \u0027","exten":"6000"}')
    'resolve.badnum'  = @('resolve', '{"context":"from-internal","exten":"1 2"}')
    'endpoint.bad'    = @('endpoint', '{"name":"-x; reboot"}')
    'config.bad'      = @('config', '{"file":"../shadow"}')
    'history'         = @('pjsip_history', '{}')
    'history.entry'   = @('pjsip_history_entry', '{"num":0}')
    'history.txentry' = @('pjsip_history_entry', '{"num":1}')
    'history.badent'  = @('pjsip_history_entry', '{"num":"0; reboot"}')
    'history.on'      = @('pjsip_history_control', '{"action":"on"}')
    'history.badact'  = @('pjsip_history_control', '{"action":"on; reboot"}')
}

function Invoke-Remote {
    <#
    .SYNOPSIS
    Runs a POSIX shell script on the router over ssh, with LF line endings (BusyBox sh rejects CRLF).
    .PARAMETER Script
    Shell script text.
    #>
    param([string]$Script)

    # The script goes in on stdin: a long command line is refused by some SSH servers. PowerShell ends the piped text with CR LF, so the
    # last line is a comment that swallows the CR.
    # 255 is "no connection" (dropbear refuses one while too many others are signing in): try again, as Invoke-Native does.
    for ($attempt = 1; ; $attempt++) {
        (($Script -replace "`r`n", "`n") + "`n# end") | & ssh $Router 'sh -s'
        if ($LASTEXITCODE -ne 255 -or $attempt -ge 3) { break }
        Start-Sleep -Seconds $attempt
    }
    if ($LASTEXITCODE -ne 0) { throw "ssh failed with exit code $LASTEXITCODE" }
}

try {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory (Join-Path $work 'out') -Force | Out-Null

    Write-Host '1/5 Pure model tests'
    $models = @(Get-ChildItem $here -Filter '*.test.mjs' | ForEach-Object FullName)
    if ($models) { Invoke-Native 'node' (@('--no-warnings=ExperimentalWarning', '--experimental-vm-modules', '--test') + $models) }

    Write-Host '2/5 Uploading the plugin and capturing real Asterisk output'
    Invoke-Remote "rm -rf $remote; mkdir -p $remote/fx-real"
    Invoke-Native 'scp' @('-O', $plugin, (Join-Path $here 'harness.uc'), "${Router}:$remote/")
    Invoke-Native 'scp' @('-O', '-r', $libs, "${Router}:$remote/")
    # ucode -L puts the uploaded libraries ahead of the deployed ones, so the repository code is what runs.
    $capture = @'
set -e
cd @R@
tr -d '\r' < flab.asterisk.uc > p.uc; tr -d '\r' < harness.uc > h.uc
for f in flab/*.uc; do tr -d '\r' < $f > $f.l && mv $f.l $f; done
sed -i "s#/tmp/flab.asterisk.uc#@R@/p.uc#" h.uc
d=@R@/fx-real
date +%s > $d/clock.txt
date '+%b %e %H:%M:%S' > $d/now-log.txt
run() { FLAB_RECORD=$d FLAB_METHOD=$1 FLAB_ARGS="$2" ucode -L "@R@/*.uc" h.uc > /dev/null; }
for m in status pjsip dialplan config active; do run $m '{}'; done
run config '{"file":"pjsip.conf"}'
run config '{"file":"extensions.conf"}'
run endpoint '{"name":"Vodafone"}'
'@
    Invoke-Remote ($capture -replace '@R@', $remote)
    Invoke-Native 'scp' @('-O', '-r', "${Router}:$remote/fx-real", $work)

    Write-Host '3/5 Building scenarios'
    Invoke-Native 'node' @((Join-Path $here 'mkfx.mjs'), $work)

    Write-Host '4/5 Running flab.asterisk against each scenario on the router'
    Invoke-Native 'scp' (@('-O', '-r') + @($scenarios | ForEach-Object { Join-Path $work $_ }) + "${Router}:$remote/")
    # One shell function per scenario (its calls in order, with its own error file); three scenarios run at a time.
    $functions = for ($i = 0; $i -lt $scenarios.Count; $i++) {
        $sc = $scenarios[$i]
        $set = @($methods.GetEnumerator())
        if ($sc -eq 'base') { $set += @($baseOnly.GetEnumerator()) }
        "run_$i() {"
        foreach ($entry in $set) {
            $method, $json = $entry.Value
            "  FLAB_FIXTURES=$remote/$sc FLAB_METHOD=$method FLAB_ARGS='$json' ucode -L `"$remote/*.uc`" h.uc > out-$sc.$($entry.Key).json 2> err-$sc.txt || { echo `"$sc $($entry.Key) failed:`"; cat err-$sc.txt; return 1; }"
            "  if [ -s err-$sc.txt ]; then echo `"$sc $($entry.Key) wrote to stderr:`"; cat err-$sc.txt; return 1; fi"
        }
        '}'
    }
    $calls = for ($i = 0; $i -lt $scenarios.Count; $i += 3) {
        $batch = $i..([Math]::Min($i + 2, $scenarios.Count - 1))
        'pids=""'
        foreach ($b in $batch) { "run_$b & pids=`"`$pids `$!`"" }
        'for pid in $pids; do wait "$pid" || exit 1; done'
    }
    Invoke-Remote ("set -e`ncd $remote`nfor sc in $($scenarios -join ' '); do for f in `$sc/*; do tr -d '\r' < `$f > `$f.l && mv `$f.l `$f; done; done`n" + ($functions -join "`n") + "`n" + ($calls -join "`n"))
    Invoke-Native 'scp' @('-O', "${Router}:$remote/out-*.json", (Join-Path $work 'out'))
    Get-ChildItem (Join-Path $work 'out') -Filter 'out-*.json' | Rename-Item -NewName { $_.Name -replace '^out-', '' }

    Write-Host '5/5 Asserting'
    Invoke-Native 'node' @((Join-Path $here 'assert.mjs'), (Join-Path $work 'out'))

    if ($Browser) {
        Write-Host 'Browser test'
        $session = New-TestSession -Router $Router
        $sid = $session.Sid
        $env:FLAB_URL = $Url
        $env:FLAB_SID = $sid
        $env:FLAB_ACLS = $session.Acls
        Invoke-PlaywrightNode -Script (Join-Path $here 'live.mjs') -Arguments @((Join-Path $work 'out'))
    }
}
finally {
    if ($sid) { Remove-TestSession -Router $Router -Sid $sid }
    if (-not $Keep) {
        Remove-RemotePath -Router $Router -Paths $remote
        Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    }
}
