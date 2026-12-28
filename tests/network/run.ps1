#Requires -Version 7.0
<#
.SYNOPSIS
Tests the Network, Devices and Interfaces (with its bridges), Wi-Fi radio, Mesh, WireGuard, Firewall and Logs pages (and the fan and throttling state of the Overview) against captured and synthetic router states without changing the router.

.DESCRIPTION
1. Runs the rate-tracker, firewall-matrix, log-helper, session/uci-helper and sensor unit tests (no router needed).
2. Captures what the flab.network, flab.radio, flab.mesh, flab.wireguard, flab.firewall and flab.logs plugins read by
   running each once on the router with FLAB_RECORD set (keys and passwords are blanked while recording).
3. Derives synthetic scenarios, taking every board fact (ports, switches, radios) from the capture: link down,
   downshifted link, kernel STP root / blocked port / STP off, user-space STP, VLAN filtering, a second bridge, a high
   bridge port number, a MAC in two VLANs, PHYs named by phy-handle, no devices, a radio that is down or disabled, DFS,
   a channel change, a new SSID, a phy with three radios, mesh peers and paths, WireGuard peers (stale, never connected,
   interface down, new peer at run time, no firewall zone, no WireGuard at all), firewall states (no nftables,
   a port forward, an open WAN, a disabled or unnamed rule, an interface in no zone, a full connection table),
   logs (unparsable lines, secrets to redact, empty logs) and fake sensor trees with fans and throttling.
4. Runs the repository's plugins on the router against every scenario (FLAB_FIXTURES) and asserts the JSON,
   including that no secret is forwarded.
5. With -Browser, opens the deployed UI in Edge and drives the pages through the scenarios live,
   checking that tiles, port tiles, the bridges on the network board, radio cards, mesh and WireGuard cards, the firewall
   matrix and findings follow without a reload.

Needs ssh/scp access to the router and Node.js. -Browser also needs the deployed UI (tools/package.ps1 -Action
Deploy) and installs playwright-core into the temporary work folder. Everything it creates on the router
(/tmp/flab-net-test) and locally is removed afterwards.

.PARAMETER Router
SSH destination of the router.

.PARAMETER Url
Base URL of the deployed UI (used by -Browser).

.PARAMETER Browser
Also run the live-update browser test.
#>
[CmdletBinding()]
param(
    [string]$Router = 'root@openwrt.lab.formicalab.casa',
    [string]$Url = 'https://openwrt.lab.formicalab.casa/flab/',
    [switch]$Browser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
. (Join-Path $here '..\TestSession.ps1')
$sid = $null
$root = (Resolve-Path (Join-Path $here '..\..')).Path
# Every rpcd plugin the suite exercises; each is captured once and then run against every scenario.
$plugins = 'flab.network', 'flab.radio', 'flab.mesh', 'flab.wireguard', 'flab.firewall', 'flab.logs'
$libs = Join-Path $root 'rpcd\lib\flab'
$work = Join-Path ([IO.Path]::GetTempPath()) 'flab-net-test'
$remote = '/tmp/flab-net-test'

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

    #region Unit test
    Write-Host '1/5 Unit tests: rate tracker, firewall matrix, log helpers, session and uci helpers'
    Invoke-Native 'node' @((Join-Path $here 'rates.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here 'firewall.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here 'logs.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here 'uci.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here 'sensors.test.mjs'))
    #endregion

    #region Capture the real baseline
    Write-Host '2/5 Capturing real router state'
    Invoke-Remote "rm -rf $remote; mkdir -p $remote/fx-real"
    Invoke-Native 'scp' (@('-O', '-r', $libs, (Join-Path $here 'harness.uc'), (Join-Path $here 'cable-harness.uc'), (Join-Path $root 'rpcd\ucode\flab.sensors.uc')) + @($plugins | ForEach-Object { Join-Path $root "rpcd\ucode\$_.uc" }) + "${Router}:$remote/")
    # The plugins record everything they read (FLAB_RECORD, see rpcd/lib/flab/util.uc), so the capture is
    # simply one real run of each plugin. Keys and passwords are blanked while recording. ucode -L puts the
    # uploaded libraries ahead of the deployed ones, so the repository code is what runs.
    Invoke-Remote @"
set -e
cd $remote
for f in *.uc flab/*.uc; do tr -d '\r' < `$f > `$f.l && mv `$f.l `$f; done
for p in $($plugins -join ' '); do
  FLAB_RECORD=$remote/fx-real FLAB_PLUGIN=$remote/`$p.uc ucode -L "$remote/*.uc" harness.uc > /dev/null
done
"@
    Copy-FromRouter -Router $Router -RemoteDir $remote -Pattern 'fx-real' -Destination $work
    #endregion

    #region Build scenarios and run the plugins against them on the router
    Write-Host '3/5 Building scenarios'
    Invoke-Native 'node' @((Join-Path $here 'mkfx.mjs'), $work)
    $scenarios = @(Get-Content (Join-Path $work 'scenarios.json') -Raw | ConvertFrom-Json)
    $sensorTrees = @(Get-Content (Join-Path $work 'sensors.json') -Raw | ConvertFrom-Json)

    Write-Host '4/5 Running the plugins against each scenario on the router'
    Copy-ToRouter -Router $Router -SourceDir $work -Items ($scenarios + $sensorTrees) -RemoteDir $remote
    Invoke-Remote @"
set -e
cd $remote
run_sc() {
  sc="`$1"
  for p in $($plugins -join ' '); do
    FLAB_PLUGIN=$remote/`$p.uc FLAB_FIXTURES=$remote/`$sc ucode -L "$remote/*.uc" harness.uc > out-`$sc.`$p.json 2> err-`$sc.`$p.txt || { echo "`$sc/`$p failed:"; cat err-`$sc.`$p.txt; return 1; }
    if [ -s err-`$sc.`$p.txt ]; then echo "`$sc/`$p wrote to stderr:"; cat err-`$sc.`$p.txt; return 1; fi
  done
}
pids=""; n=0
for sc in $($scenarios -join ' '); do
  run_sc "`$sc" &
  pids="`$pids `$!"
  n=`$((n + 1))
  if [ "`$n" -ge 4 ]; then
    for pid in `$pids; do wait "`$pid" || exit 1; done
    pids=""; n=0
  fi
done
for pid in `$pids; do wait "`$pid" || exit 1; done
# The cable-test and scan calls (fixtures only: the harness refuses to run without them, so no cable is tested and no link drops).
FLAB_PLUGIN=$remote/flab.network.uc FLAB_FIXTURES=$remote/n-cable FLAB_CASES=$remote/n-cable/cable-cases.json ucode -L "$remote/*.uc" cable-harness.uc > out-cable.json 2> err-cable.txt || { echo "cable test failed:"; cat err-cable.txt; exit 1; }
if [ -s err-cable.txt ]; then echo "cable test wrote to stderr:"; cat err-cable.txt; exit 1; fi
FLAB_PLUGIN=$remote/flab.radio.uc FLAB_FIXTURES=$remote/r-multiradio FLAB_CASES=$remote/r-multiradio/scan-cases.json ucode -L "$remote/*.uc" cable-harness.uc > out-scan.json 2> err-scan.txt || { echo "scan failed:"; cat err-scan.txt; exit 1; }
if [ -s err-scan.txt ]; then echo "scan wrote to stderr:"; cat err-scan.txt; exit 1; fi
# flab.sensors reads sysfs directly: run a copy whose two directories are the fake trees.
for sc in $($sensorTrees -join ' '); do
  sed -e "s#^const THERMAL = .*#const THERMAL = '$remote/`$sc/thermal';#" -e "s#^const HWMON = .*#const HWMON = '$remote/`$sc/hwmon';#" flab.sensors.uc > sensors-fx.uc
  grep -q "$remote/`$sc/thermal" sensors-fx.uc && grep -q "$remote/`$sc/hwmon" sensors-fx.uc || { echo "flab.sensors.uc has no THERMAL/HWMON constants to redirect"; exit 1; }
  FLAB_PLUGIN=$remote/sensors-fx.uc ucode -L "$remote/*.uc" harness.uc > out-`$sc.flab.sensors.json 2> err-sensors.txt || { echo "`$sc/flab.sensors failed:"; cat err-sensors.txt; exit 1; }
  if [ -s err-sensors.txt ]; then echo "`$sc/flab.sensors wrote to stderr:"; cat err-sensors.txt; exit 1; fi
done
"@
    Copy-FromRouter -Router $Router -RemoteDir $remote -Pattern 'out-*.json' -Destination (Join-Path $work 'out')
    Get-ChildItem (Join-Path $work 'out') -Filter 'out-*.json' | Rename-Item -NewName { $_.Name -replace '^out-', '' }
    Copy-Item (Join-Path $work 'expect.json') (Join-Path $work 'out\expect.json')
    #endregion

    #region Assert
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
    #endregion
}
finally {
    # Always remove the router-side work folder and the local one, even after a failure.
    Remove-TestSession -Router $Router -Sid $sid
    Remove-RemotePath -Router $Router -Paths $remote
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
