#Requires -Version 7.0
<#
.SYNOPSIS
Runs the pure test suite once, then runs selected (or all) integration and browser suites in parallel.

.DESCRIPTION
1. Runs `node tests/run-pure.mjs` once (unless -SkipPure is set).
2. With -Browser, warms the shared Playwright cache once and creates a single rpcd test session on the router
   (exposed via FLAB_SHARED_SID / FLAB_SHARED_ACLS) so individual suites reuse it instead of creating one each.
3. Executes each `tests/<suite>/run.ps1` in parallel up to -ThrottleLimit, the longest first (by the time each took in
   the last browser run, kept in %TEMP%\flab-ui-suite-times.json), printing each result as it comes with the time left.
4. Runs a suite that failed again on its own (unless -ThrottleLimit is 1), prints a timing summary, and exits nonzero if
   any suite still fails.

.PARAMETER Suites
Optional list of suite directory names under tests/ (for example 'dhcp', 'routing', 'netpanels').
Defaults to every tests/*/run.ps1 suite.

.PARAMETER Browser
Also run each suite's Playwright browser test.

.PARAMETER Router
SSH destination of the router.

.PARAMETER Url
Base URL of the deployed UI (used by -Browser).

.PARAMETER ThrottleLimit
Maximum number of suites to run concurrently (default: 4). More finish sooner but can make timing-sensitive browser
checks fail at random; a suite that fails in company is run again alone.

.PARAMETER SkipPure
Skip the initial `node tests/run-pure.mjs` pass.
#>
[CmdletBinding()]
param(
    [string[]]$Suites = @(),
    [switch]$Browser,
    [string]$Router = 'root@openwrt.lab.formicalab.casa',
    [string]$Url = 'https://openwrt.lab.formicalab.casa/flab/',
    [ValidateRange(1, 16)][int]$ThrottleLimit = 4,
    [switch]$SkipPure
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

#region Setup
$here = $PSScriptRoot
$root = (Resolve-Path (Join-Path $here '..')).Path
. (Join-Path $here 'TestSession.ps1')

$allScripts = Get-ChildItem $here -Directory | ForEach-Object {
    $run = Join-Path $_.FullName 'run.ps1'
    if (Test-Path $run) { [pscustomobject]@{ Name = $_.Name; Path = $run } }
} | Sort-Object Name

if ($Suites.Count -gt 0) {
    $flatSuites = @($Suites | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $wanted = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($s in $flatSuites) { [void]$wanted.Add($s) }
    $selected = @($allScripts | Where-Object { $wanted.Contains($_.Name) })
    $selectedNames = @($selected | ForEach-Object Name)
    $missing = @($flatSuites | Where-Object { -not ($selectedNames -contains $_) })
    if ($missing.Count -gt 0) { throw "Unknown test suite(s): $($missing -join ', ')" }
} else {
    $selected = @($allScripts)
}

# Longest first, so that a long suite does not start when the others are done. Seconds per suite: measured defaults,
# replaced by what each suite took last time on this machine.
$timesFile = Join-Path ([IO.Path]::GetTempPath()) 'flab-ui-suite-times.json'
$times = @{ toolbox = 375; network = 330; traffic = 192; wifiedit = 154; wgedit = 135; nlbwedit = 133; ifedit = 126; asterisk = 121; fwedit = 110 }
if (Test-Path $timesFile) {
    foreach ($entry in (Get-Content $timesFile -Raw | ConvertFrom-Json -AsHashtable).GetEnumerator()) { $times[$entry.Key] = $entry.Value }
}
$selected = @($selected | Sort-Object @{ Expression = { $times[$_.Name] ?? 60 }; Descending = $true }, Name)

$sharedSid = $null
$prevSid = $env:FLAB_SHARED_SID
$prevAcls = $env:FLAB_SHARED_ACLS
$totalSw = [System.Diagnostics.Stopwatch]::StartNew()
#endregion

#region Run
try {
    if (-not $SkipPure) {
        Write-Host '== Pure tests (tests/run-pure.mjs) =='
        $pureSw = [System.Diagnostics.Stopwatch]::StartNew()
        Invoke-Native 'node' @((Join-Path $here 'run-pure.mjs'))
        Write-Host ("Pure tests passed in {0:F1}s`n" -f $pureSw.Elapsed.TotalSeconds)
    }

    if ($Browser) {
        # Warm Playwright cache once before parallel workers start.
        [void](Get-PlaywrightLoader)
        # Create one shared rpcd session if any selected suite needs a router.
        $needsRouter = @($selected | Where-Object { $_.Name -ne 'netpanels' }).Count -gt 0
        if ($needsRouter) {
            $session = New-TestSession -Router $Router
            $sharedSid = $session.Sid
            $env:FLAB_SHARED_SID = $sharedSid
            $env:FLAB_SHARED_ACLS = $session.Acls
        }
    }

    # Runs one suite script; its output is kept for after, so that the suites running at once do not interleave.
    $runSuite = {
        $suite = $_
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $pwshArgs = @('-NoProfile', '-File', $suite.Path)
        if ($using:Browser) { $pwshArgs += '-Browser' }
        if ($suite.Name -ne 'netpanels') {
            $pwshArgs += @('-Router', $using:Router, '-Url', $using:Url)
        }
        $output = & pwsh @pwshArgs 2>&1 | Out-String
        $code = $LASTEXITCODE
        [pscustomobject]@{
            Name     = $suite.Name
            ExitCode = $code
            Seconds  = [math]::Round($sw.Elapsed.TotalSeconds, 1)
            Output   = $output
        }
    }
    # Runs $suites, $limit at a time, and says each result as it comes, with the time the others took last time. A failure's
    # output is printed at once.
    function Invoke-Suites($suites, [int]$limit) {
        $left = [System.Collections.Generic.Dictionary[string, double]]::new()
        foreach ($s in $suites) { $left[$s.Name] = $times[$s.Name] ?? 60 }
        $done = 0
        $suites | ForEach-Object -ThrottleLimit $limit -Parallel $runSuite | ForEach-Object {
            $done++
            [void]$left.Remove($_.Name)
            $eta = if ($left.Count) {
                $total = ($left.Values | Measure-Object -Sum -Maximum)
                'about {0} left' -f (Format-Time ([math]::Max($total.Sum / [math]::Min($limit, $left.Count), $total.Maximum)))
            } else { 'all done' }
            Write-Host ('[{0,2}/{1}] {2}  {3,-14} {4,6}   {5}' -f $done, @($suites).Count, $(if ($_.ExitCode -eq 0) { 'PASS' } else { 'FAIL' }), $_.Name, (Format-Time $_.Seconds), $eta)
            if ($_.ExitCode -ne 0) { Write-Host "`n--- FAILED: $($_.Name) (exit $($_.ExitCode)) ---`n$($_.Output)" }
            $_
        }
    }
    function Format-Time([double]$seconds) {
        if ($seconds -lt 90) { '{0:F0}s' -f $seconds } else { '{0:F0} min' -f ($seconds / 60) }
    }

    $expected = ($selected | ForEach-Object { $times[$_.Name] ?? 60 } | Measure-Object -Sum -Maximum)
    Write-Host ("== Running {0} suite(s) (ThrottleLimit={1}, Browser={2}), about {3} by the last times ==" -f $selected.Count, $ThrottleLimit, [bool]$Browser,
        (Format-Time ([math]::Max($expected.Sum / [math]::Min($ThrottleLimit, $selected.Count), $expected.Maximum))))
    $results = @(Invoke-Suites $selected $ThrottleLimit)

    # A suite that failed while others were running is run again alone: what passes then failed for the company it had.
    $retried = @{}
    $failedNames = @($results | Where-Object ExitCode -NE 0 | ForEach-Object Name)
    if ($failedNames.Count -and $ThrottleLimit -gt 1) {
        Write-Host "`n== Running the $($failedNames.Count) failed suite(s) again, one at a time =="
        foreach ($again in Invoke-Suites @($selected | Where-Object Name -In $failedNames) 1) { $retried[$again.Name] = $again }
        $results = @($results | ForEach-Object { if ($retried.ContainsKey($_.Name)) { $retried[$_.Name] } else { $_ } })
    }

    Write-Host "`n== Summary =="
    $failed = @()
    foreach ($r in ($results | Sort-Object Name)) {
        $status = if ($r.ExitCode -eq 0) { 'PASS' } else { 'FAIL' }
        $note = if ($r.ExitCode -eq 0 -and $retried.ContainsKey($r.Name)) { '  (failed with others running, passed alone)' } else { '' }
        Write-Host ("  {0}  {1,-14} {2,6:F1}s{3}" -f $status, $r.Name, $r.Seconds, $note)
        if ($r.ExitCode -ne 0) { $failed += $r }
    }
    Write-Host ("Total wall time: {0:F1}s" -f $totalSw.Elapsed.TotalSeconds)
    # Only a suite that passed says how long it takes (a failure may have ended early), and only with its browser test, which is most of it.
    if ($Browser) {
        foreach ($r in $results) { if ($r.ExitCode -eq 0) { $times[$r.Name] = $r.Seconds } }
        $times | ConvertTo-Json | Set-Content $timesFile
    }

    if ($failed.Count -gt 0) {
        throw "$($failed.Count) suite(s) failed: $($failed.Name -join ', ')"
    }
}
finally {
    if ($sharedSid) {
        $env:FLAB_SHARED_SID = $null
        Remove-TestSession -Router $Router -Sid $sharedSid
    }
    $env:FLAB_SHARED_SID = $prevSid
    $env:FLAB_SHARED_ACLS = $prevAcls
}
#endregion
