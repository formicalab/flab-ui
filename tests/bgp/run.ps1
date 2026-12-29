#Requires -Version 7.0
<#
.SYNOPSIS
Tests the BGP tab of the Routing page against captured and synthetic BIRD states without touching the router's BGP sessions.

.DESCRIPTION
1. Captures the real birdc/ip output the flab.bgp plugin parses (read-only commands).
2. Derives synthetic scenarios from it: a peer that is down, a dual-stack setup with IPv6 routes and
   changed announcements.
3. Runs the repository's flab.bgp.uc on the router against every scenario (FLAB_BGP_FIXTURES) and
   asserts the parsed JSON.
4. With -Browser, opens the deployed UI in Edge and drives the page through the scenarios live, checking
   that peers, routes, announcements, health findings and colors update without a reload.

Needs ssh/scp access to the router and Node.js. -Browser also needs the deployed UI (tools/package.ps1 -Action
Deploy) and installs playwright-core into the temporary work folder. Everything it creates on the router
(/tmp/flab-bgp-test) and locally is removed afterwards.

.PARAMETER Router
SSH destination of the router.

.PARAMETER Url
Base URL of the deployed UI (used by -Browser).

.PARAMETER Browser
Also run the live-update browser test.

.PARAMETER KeepWork
Keep the local work folder (the plugin outputs and the browser test's node modules) after the run, so the browser test
can be repeated by hand. The folder is %TEMP%\flab-bgp-test.
#>
[CmdletBinding()]
param(
    [string]$Router = 'root@openwrt.lab.formicalab.casa',
    [string]$Url = 'https://openwrt.lab.formicalab.casa/flab/',
    [switch]$Browser,
    [switch]$KeepWork
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
. (Join-Path $here '..\TestSession.ps1')
$sid = $null
$root = (Resolve-Path (Join-Path $here '..\..')).Path
$plugin = Join-Path $root 'rpcd\ucode\flab.bgp.uc'
$libs = Join-Path $root 'rpcd\lib\flab'
$work = Join-Path ([IO.Path]::GetTempPath()) 'flab-bgp-test'
$remote = '/tmp/flab-bgp-test'
# Scenario directories built by mkfx.mjs (base = unchanged capture); each is also the name of its output JSON.
$scenarios = 'base', 'down', 'dual', 'announce', 'tools', 'badcheck', 'save'
# Method calls made against the tools and badcheck scenarios (config file, check, actions); each is also the name of its output JSON.
$calls = 'config', 'check_ok', 'check_bad', 'act_restart', 'act_refresh', 'act_fail', 'act_badname', 'act_notbgp', 'act_unknown', 'act_badaction'

#region Helpers
function Invoke-Remote {
    <#
    .SYNOPSIS
    Runs a POSIX shell script on the router over ssh.
    .DESCRIPTION
    Normalizes line endings to LF because BusyBox sh rejects CRLF.
    .PARAMETER Script
    Shell script text.
    #>
    param([string]$Script)

    Invoke-Native 'ssh' @($Router, ($Script -replace "`r`n", "`n"))
}
#endregion

try {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory (Join-Path $work 'out') -Force | Out-Null

    #region Capture the real baseline
    Write-Host '1/4 Capturing real BIRD output'
    Invoke-Remote @"
set -e
d=$remote/fx-real
rm -rf $remote; mkdir -p `$d
birdc show status        > `$d/show_status.txt 2>&1
birdc show protocols all > `$d/show_protocols_all.txt 2>&1
birdc show route all     > `$d/show_route_all.txt 2>&1
birdc show memory        > `$d/show_memory.txt 2>&1
for p in `$(birdc show protocols | awk 'NR>2 {print `$1}'); do birdc show route export `$p > `$d/show_route_export_`$p.txt 2>&1 || true; done
/sbin/ip -4 route show proto bird > `$d/ip4.txt 2>&1
/sbin/ip -6 route show proto bird > `$d/ip6.txt 2>&1
"@
    Invoke-Native 'scp' @('-O', '-r', "${Router}:$remote/fx-real", $work)
    #endregion

    #region Build scenarios and run the plugin against them on the router
    Write-Host '2/4 Building scenarios'
    Invoke-Native 'node' @((Join-Path $here 'mkfx.mjs'), $work)

    Write-Host '3/4 Running flab.bgp against each scenario on the router'
    Invoke-Native 'scp' (@('-O', '-r') + @($scenarios | ForEach-Object { Join-Path $work $_ }) + "${Router}:$remote/")
    Invoke-Native 'scp' @('-O', '-r', $libs, $plugin, (Join-Path $here 'harness.uc'), "${Router}:$remote/")
    Invoke-Remote @"
set -e
cd $remote
tr -d '\r' < flab.bgp.uc > p.uc; tr -d '\r' < harness.uc > h.uc
for f in flab/*.uc; do tr -d '\r' < `$f > `$f.l && mv `$f.l `$f; done
sed -i "s#/tmp/flab.bgp.uc#$remote/p.uc#" h.uc
for sc in $($scenarios -join ' '); do
  for f in `$sc/*.txt; do tr -d '\r' < `$f > `$f.l && mv `$f.l `$f; done
  FLAB_BGP_FIXTURES=$remote/`$sc ucode -L "$remote/*.uc" h.uc > out-`$sc.json 2> err-`$sc.txt || { echo "`$sc failed:"; cat err-`$sc.txt; exit 1; }
  if [ -s err-`$sc.txt ]; then echo "`$sc wrote to stderr:"; cat err-`$sc.txt; exit 1; fi
done
# call <scenario> <output name> <method> [protocol name] [action]: one rpcd method against a scenario's fixtures.
call() {
  FLAB_BGP_FIXTURES=$remote/`$1 FLAB_BGP_METHOD=`$3 FLAB_BGP_NAME="`$4" FLAB_BGP_ACTION="`$5" ucode -L "$remote/*.uc" h.uc > out-`$2.json 2> err-`$2.txt || { echo "`$2 failed:"; cat err-`$2.txt; exit 1; }
  if [ -s err-`$2.txt ]; then echo "`$2 wrote to stderr:"; cat err-`$2.txt; exit 1; fi
}
call tools config config
call tools check_ok check
call badcheck check_bad check
call tools act_restart action azure_xfrm0 restart
call tools act_refresh action azure_xfrm1 refresh_in
call tools act_fail action azure_xfrm2 disable
call tools act_badname action 'azure_xfrm0; reboot' restart
call tools act_notbgp action kernel1 disable
call tools act_unknown action nosuch restart
call tools act_badaction action azure_xfrm0 reboot
# edit <output name> <method> [args file]: one editing call on the copy in save/; the file is kept after each.
edit() {
  FLAB_BGP_FIXTURES=$remote/save FLAB_BGP_METHOD=`$2 FLAB_BGP_ARGS="`${3:+$remote/save/`$3.args}" ucode -L "$remote/*.uc" h.uc > out-`$1.json 2> err-`$1.txt || { echo "`$1 failed:"; cat err-`$1.txt; exit 1; }
  if [ -s err-`$1.txt ]; then echo "`$1 wrote to stderr:"; cat err-`$1.txt; exit 1; fi
  cp save/bird_conf.txt out-`$1_file.json
}
edit stale config_save stale
edit moved draft_check moved
edit save config_save save
cp save/checked.conf out-checked.json
cp save/apply/run.conf out-run.json
edit pending config_save again
edit confirm config_confirm
edit again config_save again
edit rollback config_rollback
edit third config_save again
echo '# changed on the router' >> save/bird_conf.txt
edit late config_confirm
"@
    Copy-FromRouter -Router $Router -RemoteDir $remote -Pattern 'out-*.json' -Destination (Join-Path $work 'out')
    Get-ChildItem (Join-Path $work 'out') -Filter 'out-*.json' | Rename-Item -NewName { $_.Name -replace '^out-', '' }
    #endregion

    #region Assert
    Write-Host '4/4 Asserting'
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
    #endregion
}
finally {
    # Always remove the router-side work folder and the local one, even after a failure.
    Remove-TestSession -Router $Router -Sid $sid
    Remove-RemotePath -Router $Router -Paths $remote
    if (-not $KeepWork) { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
}
