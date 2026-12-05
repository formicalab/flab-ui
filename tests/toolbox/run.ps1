#Requires -Version 7.0
<#
.SYNOPSIS
Tests the Toolbox page (connectivity check, ping, traceroute, DNS lookup and comparison, TLS certificate check).

.DESCRIPTION
1. Unit tests of the page model (the request a form may build, the parsers of every tool's output, the connectivity
   check's verdicts, a certificate's findings), against output the routers really printed (samples.mjs,
   samples-tools.mjs).
2. Runs the repository's flab.diag.uc on the router for real: jobs against loopback and localhost (ping, traceroute,
   DNS, the router's own HTTPS certificate, a comparison, a whole connectivity check), read while they run and after,
   stopped, refused (every line of refusals.txt, several of which would create a canary file if a command ran), with
   job ids that are not the plugin's own, and with the cap of three running jobs. The plugin is run with CRLF line
   endings, as a Windows checkout deploys it. Nothing leaves the router except what the connectivity check itself
   asks of the internet.
3. With -Browser, opens the deployed UI in Edge with a temporary rpcd session (tests/TestSession.ps1) and drives the
   Toolbox page with a scripted job engine in place of flab.diag, so no tool runs on the router. Nothing reaches the
   router's configuration.

Needs ssh/scp access to the router and Node.js. -Browser also needs the deployed UI (tools/package.ps1 -Action Deploy) and
installs playwright-core into the temporary work folder. Everything created on the router
(/tmp/flab-toolbox-test, including its private diagnostic jobs) and locally is removed afterwards.

.PARAMETER Router
SSH destination of the router.

.PARAMETER Url
Base URL of the deployed UI (used by -Browser).

.PARAMETER Browser
Also run the browser test.

.PARAMETER KeepWork
Keep the local work folder (the plugin outputs and the browser test's node modules) after the run, so the browser test
can be repeated by hand. The folder is %TEMP%\flab-toolbox-test.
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
$diagPlugin = Join-Path $root 'rpcd\ucode\flab.diag.uc'
$libs = Join-Path $root 'rpcd\lib\flab'
$work = Join-Path ([IO.Path]::GetTempPath()) 'flab-toolbox-test'
$remote = '/tmp/flab-toolbox-test'

#region Helpers
function Invoke-Remote {
    <#
    .SYNOPSIS
    Runs a POSIX shell script on the router over ssh.
    .DESCRIPTION
    Normalizes line endings to LF because BusyBox sh rejects CRLF. The script is sent on the standard input of `sh -s`
    (from a file, so that no line ending is added), not as the ssh command: dropbear refuses commands longer than a few
    kilobytes ("String too long"), and the diagnostics script is longer.
    .PARAMETER Script
    Shell script text.
    #>
    param([string]$Script)

    $file = Join-Path $env:TEMP "flab-toolbox-remote-$PID.sh"
    [IO.File]::WriteAllText($file, ($Script -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding($false)))
    try { Invoke-Native 'cmd' @('/c', "ssh $Router sh -s < `"$file`"") }
    finally { Remove-Item $file -ErrorAction SilentlyContinue }
}
#endregion

try {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory (Join-Path $work 'out') -Force | Out-Null

    Write-Host '1/3 Unit tests: the Toolbox model and the newer tools'
    Invoke-Native 'node' @((Join-Path $here 'model.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here 'tools.test.mjs'))
    Invoke-Native 'node' @((Join-Path $here 'output.test.mjs'))

    Write-Host '2/3 Running the diagnostics plugin on the router (real jobs against loopback)'
    Invoke-Remote "rm -rf $remote; mkdir -p $remote"
    Invoke-Native 'scp' @('-O', '-r', $libs, $diagPlugin, (Join-Path $here 'harness.uc'), (Join-Path $here 'refusals.txt'), (Join-Path $here 'wake-refusals.txt'), "${Router}:$remote/")
    Invoke-Remote @"
set -e
cd $remote
for f in *.uc flab/*.uc refusals.txt wake-refusals.txt; do tr -d '\r' < `$f > `$f.l && mv `$f.l `$f; done
# The plugin is run with CRLF line endings, as a Windows checkout deploys it: its scripts must not carry the CRs.
sed 's/`$/\r/' flab.diag.uc > flab.diag.uc.l && mv flab.diag.uc.l flab.diag.uc
"@
    $diagScript = @'
set -e
cd @REMOTE@
d() { FLAB_DIAG_ROOT=@REMOTE@/jobs FLAB_PLUGIN=@REMOTE@/flab.diag.uc FLAB_METHOD="$1" FLAB_ARGS="$2" ucode -L "@REMOTE@/*.uc" harness.uc; }
idof() { sed -n 's/.*"id": "\([0-9a-f]*\)".*/\1/p'; }
sizeof() { sed -n 's/.*"size": \([0-9]*\).*/\1/p'; }
# Jobs that are still running (not finished, and the process alive).
running_jobs() {
  n=0
  for j in @REMOTE@/jobs/*; do
    [ -d "$j" ] || continue
    [ -f "$j/rc" ] && continue
    pid=$(cat "$j/pid" 2>/dev/null); [ -n "$pid" ] && [ -d "/proc/$pid" ] && n=$((n + 1))
  done
  echo $n
}
rm -rf @REMOTE@/jobs
d status '' > out-diag-status.json

# A ping read while it runs, after it ended, from its end and from an offset.
d start '{"tool":"ping","host":"127.0.0.1","count":5}' > out-diag-ping.start.json
id=$(idof < out-diag-ping.start.json)
sleep 2; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-ping.running.json
sleep 5; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-ping.done.json
size=$(sizeof < out-diag-ping.done.json)
d read "{\"id\":\"$id\",\"from\":$size}" > out-diag-ping.tail.json
d read "{\"id\":\"$id\",\"from\":$((size - 40))}" > out-diag-ping.part.json

# Stopping a running job.
d start '{"tool":"ping","host":"127.0.0.1","count":10}' > out-diag-stop.start.json
id=$(idof < out-diag-stop.start.json)
sleep 2; d stop "{\"id\":\"$id\"}" > out-diag-stop.stop.json
sleep 1; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-stop.read.json
ps | grep -c '[p]ing -c 10' > out-diag-stop.procs.txt || true
d stop "{\"id\":\"$id\"}" > out-diag-stop.again.json

# A DNS lookup and a traceroute, both against this router.
d start '{"tool":"dns","host":"localhost","type":"A"}' > out-diag-dns.start.json
id=$(idof < out-diag-dns.start.json); sleep 3; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-dns.read.json
d start '{"tool":"traceroute","host":"127.0.0.1","hops":3,"probes":1}' > out-diag-trace.start.json
id=$(idof < out-diag-trace.start.json); sleep 3; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-trace.read.json
d start '{"tool":"traceroute","host":"127.0.0.1","hops":3,"probes":1,"resolve":true}' > out-diag-resolve.start.json
id=$(idof < out-diag-resolve.start.json); sleep 4; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-resolve.read.json

# The options that are allowed (the command line is what matters; the jobs end within a few seconds).
d start '{"tool":"ping","host":"127.0.0.1","count":1,"size":100,"family":"4","source":"lo"}' > out-diag-variant1.json
d start '{"tool":"traceroute","host":"127.0.0.1","hops":5,"probes":3,"method":"icmp","family":"4","source":"127.0.0.1"}' > out-diag-variant2.json
d start '{"tool":"dns","host":"127.0.0.1","type":"PTR"}' > out-diag-variant3.json
d start '{"tool":"dns","host":"localhost","type":"mx","server":"127.0.0.1"}' > out-diag-variant4.json
d start '{"tool":"mtr","host":"127.0.0.1","cycles":3,"method":"tcp","port":80,"source":"127.0.0.1","resolve":true}' > out-diag-variant5.json
d start '{"tool":"mtr","host":"127.0.0.1","cycles":3,"method":"udp","size":100,"source":"lo"}' > out-diag-variant6.json
sleep 8

# The certificate check against this router's own HTTPS server (a certificate for its name, so the address does not
# match), a STARTTLS run against a closed port, the comparison against the router and loopback, and the connectivity check
# with a name that needs no outside lookup.
d start '{"tool":"tls","host":"127.0.0.1","port":443}' > out-diag-tls.start.json
id=$(idof < out-diag-tls.start.json); sleep 6; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-tls.read.json
d start '{"tool":"tls","host":"127.0.0.1","port":9,"sni":"localhost","starttls":"smtp"}' > out-diag-tls2.start.json
id=$(idof < out-diag-tls2.start.json); sleep 3; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-tls2.read.json
d start '{"tool":"compare","host":"localhost","type":"A","servers":["router","127.0.0.1","router"]}' > out-diag-compare.start.json
id=$(idof < out-diag-compare.start.json); sleep 4; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-compare.read.json
d start '{"tool":"check","host":"localhost"}' > out-diag-check.start.json
id=$(idof < out-diag-check.start.json); sleep 26; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-check.read.json
grep -c "$(printf '\r')" @REMOTE@/jobs/$id/job.sh > out-diag-check.cr || true
d start '{"tool":"check"}' > out-diag-check2.start.json
sleep 1; d stop "{\"id\":\"$(idof < out-diag-check2.start.json)\"}" > /dev/null
sleep 1; d read "{\"id\":\"$(idof < out-diag-check2.start.json)\",\"from\":0}" > out-diag-check2.read.json
ps | grep -cE '[o]penssl s_client|[p]ing -4 -c 2' > out-diag-check2.procs.txt || true
d start '{"tool":"check","host":"localhost","port":22}' > out-diag-check3.start.json
sleep 1; d stop "{\"id\":\"$(idof < out-diag-check3.start.json)\"}" > /dev/null

# mtr against loopback, a traceroute with AS lookups (loopback has no AS, so none is looked up) and a DNS trace of a real name.
d start '{"tool":"mtr","host":"127.0.0.1","cycles":3}' > out-diag-mtr.start.json
id=$(idof < out-diag-mtr.start.json); sleep 7; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-mtr.read.json
d start '{"tool":"mtr","host":"127.0.0.1","cycles":3,"asn":true}' > out-diag-mtrasn.start.json
id=$(idof < out-diag-mtrasn.start.json); sleep 8; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-mtrasn.read.json
grep -c "$(printf '\r')" @REMOTE@/jobs/$id/job.sh > out-diag-mtrasn.cr || true
d start '{"tool":"traceroute","host":"127.0.0.1","hops":3,"probes":1,"asn":true}' > out-diag-asn.start.json
id=$(idof < out-diag-asn.start.json); sleep 4; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-asn.read.json
grep -c "$(printf '\r')" @REMOTE@/jobs/$id/job.sh > out-diag-asn.cr || true
d start '{"tool":"trace","host":"example.com"}' > out-diag-dnstrace.start.json
id=$(idof < out-diag-dnstrace.start.json); sleep 20; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-dnstrace.read.json
grep -c "$(printf '\r')" @REMOTE@/jobs/$id/job.sh > out-diag-dnstrace.cr || true

# An iperf3 server on a spare port, a client on loopback, a second server refused, then stopping the first.
d start '{"tool":"iperf","minutes":1,"port":5399}' > out-diag-iperf.start.json
id=$(idof < out-diag-iperf.start.json); sleep 1
iperf3 -c 127.0.0.1 -p 5399 -t 2 > /dev/null || true
sleep 1; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-iperf.read.json
d start '{"tool":"iperf","minutes":1,"port":5398}' > out-diag-iperf.second.json
d stop "{\"id\":\"$id\"}" > out-diag-iperf.stop.json
sleep 1; d read "{\"id\":\"$id\",\"from\":0}" > out-diag-iperf.after.json
pidof iperf3 | wc -w > out-diag-iperf.procs.txt || true

# Earlier jobs may still be running, and three at once is the limit: wait for them before the capture.
for t in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do [ "$(running_jobs)" -eq 0 ] && break; sleep 1; done
# A packet capture on loopback: the packets of three pings stream in, a second capture is refused while it runs, Stop ends it
# cleanly (exit 143) with the file and the summary, and the download returns the file.
d start '{"tool":"capture","iface":"lo","seconds":60,"packets":1000,"snaplen":256,"proto":"icmp","host":"127.0.0.1"}' > out-diag-capture.start.json
id=$(idof < out-diag-capture.start.json); sleep 1
d start '{"tool":"capture","iface":"lo","seconds":5}' > out-diag-capture.second.json
ping -c 3 -W 1 127.0.0.1 > /dev/null; sleep 2
d read "{\"id\":\"$id\",\"from\":0}" > out-diag-capture.running.json
d stop "{\"id\":\"$id\"}" > /dev/null; sleep 3
d read "{\"id\":\"$id\",\"from\":0}" > out-diag-capture.read.json
d download "{\"id\":\"$id\",\"from\":0}" > out-diag-capture.download.json
d download "{\"id\":\"$id\",\"from\":100000}" > out-diag-capture.past.json
openssl base64 -A -in @REMOTE@/jobs/$id/cap.pcap > out-diag-capture.b64
tcpdump -nn -r @REMOTE@/jobs/$id/cap.pcap 2>/dev/null | wc -l > out-diag-capture.pcount
ps | grep -cE '[t]cpdump|[t]ee cap.pcap' > out-diag-capture.procs.txt || true
# An advanced filter that is a real expression, and one that tcpdump does not accept (its complaint is the result; the writer never opens the FIFO, which must not leave anything waiting).
d start '{"tool":"capture","iface":"lo","seconds":2,"packets":1,"proto":"tcp","filter":"tcp[tcpflags] & tcp-syn != 0 and (port 1 or port 2)"}' > out-diag-capture.filter.json
sleep 4; d read "{\"id\":\"$(idof < out-diag-capture.filter.json)\",\"from\":0}" > out-diag-capture.filter.read.json
d start '{"tool":"capture","iface":"lo","seconds":2,"filter":"nosuchkeyword 5"}' > out-diag-capture.badexpr.json
sleep 4; d read "{\"id\":\"$(idof < out-diag-capture.badexpr.json)\",\"from\":0}" > out-diag-capture.badexpr.read.json
ps | grep -cE '[t]cpdump|[t]ee cap.pcap' > out-diag-capture.procs2.txt || true

# Requests that must be refused: nothing may run, no job may appear, the canary file must not be created.
before=$(ls @REMOTE@/jobs | wc -l)
i=0
while IFS= read -r line; do i=$((i + 1)); d start "$line" > out-diag-refused-$i.json; done < refusals.txt
# Wake-on-LAN: one packet out of the loopback device, where nothing hears it, then every refused request (the canary is
# checked below with the others).
d wake '{"mac":"02:00:00:00:00:01","iface":"lo"}' > out-diag-wake.json
d wake '{"mac":"02-00-00-00-00-02","iface":"lo"}' > out-diag-wake2.json
i=0
while IFS= read -r line; do i=$((i + 1)); d wake "$line" > out-diag-wakerefused-$i.json; done < wake-refusals.txt
after=$(ls @REMOTE@/jobs | wc -l)
echo "$before $after" > out-diag-refused.count
if [ -e /tmp/flab-diag-canary ]; then echo yes > out-diag-canary.txt; else echo no > out-diag-canary.txt; fi
n=0
for bad in '../../etc' 'zzzzzzzzzzzz' '061e2960506' '' '061e29605065/../x' '..'; do
  d read "{\"id\":\"$bad\"}" > out-diag-badid-$n.read.json
  d stop "{\"id\":\"$bad\"}" > out-diag-badid-$n.stop.json
  d download "{\"id\":\"$bad\"}" > out-diag-badid-$n.download.json
  n=$((n + 1))
done

# At most three jobs at once; then stop them all. Wait for every earlier job to end first, and record how many were still running.
for t in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do [ "$(running_jobs)" -eq 0 ] && break; sleep 1; done
running_jobs > out-diag-cap.before
ids=''
for c in 1 2 3 4; do
  d start '{"tool":"ping","host":"127.0.0.1","count":10}' > out-diag-cap-$c.json
  ids="$ids $(idof < out-diag-cap-$c.json)"
done
sleep 1
for id in $ids; do d stop "{\"id\":\"$id\"}" > /dev/null; done
sleep 1
ps | grep -c '[p]ing -c 10' > out-diag-cap.procs.txt || true
rm -rf @REMOTE@/jobs
'@
    Invoke-Remote ($diagScript.Replace('@REMOTE@', $remote))
    Invoke-Native 'scp' @('-O', "${Router}:$remote/out-diag-*", (Join-Path $work 'out'))

    Write-Host '3/3 Asserting'
    Invoke-Native 'node' @((Join-Path $here 'assert.mjs'), (Join-Path $work 'out'))

    if ($Browser) {
        Write-Host 'Browser test'
        foreach ($f in 'live.mjs', 'samples.mjs', 'samples-tools.mjs') { Copy-Item (Join-Path $here $f) $work }
        Copy-Item (Join-Path $here 'fixtures') $work -Recurse
        Push-Location $work
        try {
            Invoke-Native 'npm' @('init', '-y', '--silent')
            Invoke-Native 'npm' @('install', '--silent', 'playwright-core')
            $env:FLAB_URL = $Url
            $session = New-TestSession -Router $Router
            $sid = $session.Sid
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
    # Always remove the router-side work folder and the local one, even after a failure.
    Remove-TestSession -Router $Router -Sid $sid
    Remove-RemotePath -Router $Router -Paths $remote
    if (-not $KeepWork) { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
}
