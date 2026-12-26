#Requires -Version 7.0
<#
.SYNOPSIS
Installs, syncs, removes, validates and releases the flab-ui OpenWrt package.

.DESCRIPTION
Deploy    downloads the CI-built apks of v<Version> (default: the latest published GitHub release), verifies every apk
          against the release's SHA-256 checksum file, removes any installed flab-ui packages, installs the release set
          (restarting rpcd), waits until every flab.* ubus object is online and verifies HTTPS access (plus byte-for-byte
          installed file hashes when the working tree matches the tag).
Sync      the fast loop for editing: copies www/ to /www/flab on the router without building an apk (with -Backend,
          also rpcd/ and restarts rpcd). Browsers pick the new files up when the page is reloaded.
Check     reports whether the Makefile version/release, the Git tag, PKG_HASH, CHANGELOG.md, the GitHub release's apk
          and the router's installed apk agree. Fails on any mismatch.
CheckFeed validates the packages checkout (admin/flab-ui Makefile, test.sh, files/ ACLs) and, when a submission branch
          exists (-SubmitBranch, default flab-ui-submit), its commits against OpenWrt's CONTRIBUTING.md, AI_POLICY.md,
          formalities.json and llm-review-rules.md.
PrepareSubmit
          rebuilds -SubmitBranch in the packages checkout as one commit on the current openwrt/packages master that holds
          the released package, and checks it. It never signs off, pushes or opens a pull request.
Remove    removes every installed flab-ui package, cleans flab-owned files and checks for package, file and rpcd residue.
Release   validates the source repository, dispatches the hosted release workflow and waits for it. GitHub Actions
          builds all APKs with an OpenWrt SDK, smoke-tests them in an OpenWrt rootfs container, attests provenance,
          tags v<Version>, publishes the release and updates the package-feed source hash. -DryRun performs the same
          hosted SDK build and container test without tagging or publishing.
Cut       the whole release in one command: takes the next patch version (or -Version), requires its CHANGELOG.md
          section, commits (-Message), checks that the feed Makefile installs everything the tree contains, pushes,
          runs the hosted release (amending the feed commit), fast-forwards the local packages checkout to the feed
          branch the workflow rewrote, and checks that the Makefile, tag, hash, changelog, feed ACL files, GitHub
          release and local and remote repositories agree. -Install also deploys the published apks on the router.
          Network hiccups are retried; the run is judged by its final status.

Packages are built exclusively in GitHub Actions CI (.github/workflows/ci.yml and release.yml), so no local
OpenWrt SDK is required. The router must run an apk-based OpenWrt (a snapshot or a release built with apk).

A Deploy, Sync -Backend or Remove replaces the plugins that serve the signed-in pages, so do not run one while a browser
test is running on the same router.

.PARAMETER Action
Deploy, Sync, Check, CheckFeed, PrepareSubmit, Remove, Release or Cut (see the description).

.PARAMETER Backend
Sync only: also copy rpcd/ and restart rpcd. Never use while a configuration apply awaits confirmation.

.PARAMETER Router
SSH destination of the router, for example root@192.168.1.1. Defaults to the FLAB_ROUTER environment variable, else
root@192.168.1.1.

.PARAMETER Version
Deploy, Release or Cut: the version without the leading v, for example 0.2.3. Deploy defaults to the latest published
GitHub release; Cut defaults to the next patch version; Release requires -Version.

.PARAMETER PackagesDir
Check, CheckFeed, PrepareSubmit, Release and Cut: checkout of the packages repository (the flab-ui branch) that holds
admin/flab-ui.
Defaults to the FLAB_PACKAGES environment variable, else a folder named packages next to this repository.

.PARAMETER Remote
Check, PrepareSubmit, Release and Cut: remote of the packages checkout that holds the released feed branch.

.PARAMETER Amend
Hosted release only: fold the package Makefile change into the package commit at the tip of the branch (force-pushing
with lease) instead of adding a commit "flab-ui: update to <Version>".

.PARAMETER Draft
Hosted release only: create the GitHub release as a draft.

.PARAMETER NotesFile
Release only, required: UTF-8 file containing the actual changelog for this version. Installation instructions and
asset/source SHA-256 notes are appended automatically. Must be a tracked file of this repository; it is read and
validated before any Git state is changed.

.PARAMETER DryRun
Release or Cut: build and smoke-test all release APKs on GitHub without tagging or publishing.

.PARAMETER Message
Cut only: commit message for the uncommitted changes of the working tree, which Cut commits and pushes first. Required
when the tree is not clean.

.PARAMETER Install
Cut only: after publishing, download the release apks, verify their checksums, install them on the router and check it.

.PARAMETER SubmitBranch
CheckFeed and PrepareSubmit: the pull request branch in -PackagesDir, compared with origin/master (default
flab-ui-submit). CheckFeed skips it when absent; PrepareSubmit creates or rebuilds it.

.PARAMETER Subset
CheckFeed only: allow admin/flab-ui in the working tree to package a phased subset of modules rather than every module in www/modules/*.json.
(-SubmitBranch is always validated with --subset automatically.)
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Deploy', 'Sync', 'Check', 'CheckFeed', 'PrepareSubmit', 'Remove', 'Release', 'Cut')][string]$Action,
    [string]$Router = $(if ($env:FLAB_ROUTER) { $env:FLAB_ROUTER } else { 'root@192.168.1.1' }),
    [ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+$')][string]$Version,
    [string]$PackagesDir = $(if ($env:FLAB_PACKAGES) { $env:FLAB_PACKAGES } else { Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) 'packages' }),
    [string]$Remote = 'fork',
    [ValidatePattern('^[A-Za-z0-9._/-]+$')][string]$SubmitBranch = 'flab-ui-submit',
    [switch]$Subset,
    [switch]$Amend,
    [switch]$Backend,
    [switch]$Draft,
    [string]$NotesFile,
    [string]$Message,
    [switch]$Install,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent

#region Helpers
function Assert-RouterName {
    <#
    .SYNOPSIS
    Rejects a -Router value that ssh or scp could take for an option or that is not a plain destination.
    .DESCRIPTION
    The value is passed to ssh and scp as an argument and its host part is used in an https URL. A leading dash would
    make ssh parse it as an option (for example -oProxyCommand=...), so only user@host forms are accepted.
    #>
    if ($Router -notmatch '^[A-Za-z0-9][A-Za-z0-9._@:%\[\]-]*$') {
        throw "-Router must be a plain ssh destination such as root@192.168.1.1, not '$Router'."
    }
}

function Test-FlabPage {
    <#
    .SYNOPSIS
    Checks that the router serves the flab-ui page over HTTPS and returns its host name.
    .DESCRIPTION
    The router normally has a self-signed certificate, so the certificate is not validated: this only proves that
    uhttpd serves /flab/, it does not authenticate the router.
    .OUTPUTS
    The host part of -Router.
    #>
    $hostName = $Router.Split('@')[-1]
    $page = Invoke-WebRequest -Uri "https://$hostName/flab/" -SkipCertificateCheck
    if ($page.StatusCode -ne 200) { throw "The page answered HTTP $($page.StatusCode)." }
    return $hostName
}

function Get-ArtifactEntries {
    <#
    .SYNOPSIS
    Returns the source files and install targets declared by tools/artifact-manifest.json.
    .DESCRIPTION
    Validates the manifest, expands each source directory and produces the exact paths expected in the package.
    .OUTPUTS
    Objects with Source, RelativePath and Target properties.
    #>
    $path = Join-Path $root 'tools\artifact-manifest.json'
    $manifest = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if (-not $manifest.entries) { throw "The artifact manifest has no entries: $path" }
    $entries = foreach ($entry in $manifest.entries) {
        $glob = $entry.PSObject.Properties['glob']?.Value
        $source = Join-Path $root ($entry.source -replace '/', '\')
        if (-not (Test-Path -LiteralPath $source -PathType Container)) { throw "Artifact source directory is missing: $($entry.source)" }
        $files = @(Get-ChildItem -LiteralPath $source -Recurse -File)
        if ($glob) { $files = @($files | Where-Object { $_.Name -like $glob }) }
        if (-not $files) { throw "Artifact source has no matching files: $($entry.source)" }
        foreach ($file in $files) {
            $relative = [IO.Path]::GetRelativePath($source, $file.FullName) -replace '\\', '/'
            [pscustomobject]@{
                Source = $file.FullName
                RelativePath = $relative
                Target = ($entry.target.TrimEnd('/') + '/' + $relative)
            }
        }
    }
    return $entries
}

function Test-ArtifactContract {
    <#
    .SYNOPSIS
    Checks the source artifact manifest before a build or sync.
    .DESCRIPTION
    Ensures targets are absolute, unique and free of whitespace, and that plugin/ACL names remain paired. (Get-ArtifactEntries
    already fails on a missing source.)
    .OUTPUTS
    The resolved artifact entries.
    #>
    $entries = @(Get-ArtifactEntries)
    $targets = @($entries | ForEach-Object Target)
    if ($targets.Count -ne @($targets | Select-Object -Unique).Count) { throw 'The artifact manifest maps two source files to the same install path.' }
    $plugins = @($entries | Where-Object { $_.Target -like '/usr/share/rpcd/ucode/flab.*.uc' } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.Target) })
    $acls = @($entries | Where-Object { $_.Target -like '/usr/share/rpcd/acl.d/flab-*.json' } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.Target) })
    foreach ($plugin in $plugins) {
        $expectedAcl = $plugin.Replace('flab.', 'flab-')
        if ($expectedAcl -notin $acls) { throw "Missing ACL artifact $expectedAcl.json for $plugin." }
    }
    foreach ($entry in $entries) {
        if (-not $entry.Target.StartsWith('/')) { throw "Artifact target must be absolute: $($entry.Target)" }
        if ($entry.Target -match '\s') { throw "Artifact target contains whitespace and cannot use sha256sum -c: $($entry.Target)" }
    }
    return $entries
}

function Read-LfText {
    <#
    .SYNOPSIS
    Reads a text file with its line endings normalized to LF.
    .DESCRIPTION
    The router, Git's canonical form and the packages tree use LF, while a Windows checkout may hold CRLF.
    .PARAMETER Path
    File to read.
    .OUTPUTS
    The text.
    #>
    param([Parameter(Mandatory)][string]$Path)

    return [IO.File]::ReadAllText($Path).Replace("`r`n", "`n").Replace("`r", "`n")
}

function Get-InstalledArtifactHash {
    <#
    .SYNOPSIS
    Returns the hash expected for an artifact after package installation.
    .DESCRIPTION
    OpenWrt-owned ACL copies are normalized to LF in the packages tree. Feed builds also contain Git's LF form of
    text files, while working-tree builds retain the checkout bytes.
    .PARAMETER Entry
    One resolved artifact-manifest entry.
    .PARAMETER FromFeed
    The artifact came from the immutable Git tag tarball rather than the local working tree.
    .OUTPUTS
    The lowercase SHA-256 hash installed on the router.
    #>
    param([Parameter(Mandatory)]$Entry, [switch]$FromFeed)

    $textExtensions = @('.css', '.html', '.js', '.json', '.md', '.svg', '.uc', '')
    $extension = [IO.Path]::GetExtension($Entry.Source)
    if ($Entry.Target -like '/usr/share/rpcd/acl.d/flab-*.json' -or ($FromFeed -and $extension -in $textExtensions)) {
        $text = Read-LfText $Entry.Source
        $bytes = [Text.UTF8Encoding]::new($false).GetBytes($text)
        return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
    }
    return (Get-FileHash -LiteralPath $Entry.Source -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Test-InstalledArtifacts {
    <#
    .SYNOPSIS
    Verifies the installed flab-ui file contract on the router.
    .DESCRIPTION
    Checks every manifest target with sha256sum and rejects extra files under /www/flab and in the plugin, library
    and ACL directories.
    .PARAMETER Entries
    Resolved artifact-manifest entries.
    .PARAMETER FromFeed
    Compare against the Git tag form of the files (see Get-InstalledArtifactHash).
    #>
    param([Parameter(Mandatory)]$Entries, [switch]$FromFeed)

    $checks = @($Entries | ForEach-Object { "$(Get-InstalledArtifactHash -Entry $_ -FromFeed:$FromFeed)  $($_.Target)" })
    $local = Join-Path ([IO.Path]::GetTempPath()) ("flab-artifacts-$PID.txt")
    $remote = "/tmp/flab-artifacts-$PID.expected"
    [IO.File]::WriteAllText($local, (($checks -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
    try {
        scp -O -q $local "${Router}:$remote"
        if ($LASTEXITCODE -ne 0) { throw "scp failed with exit code $LASTEXITCODE" }
        Invoke-Remote @"
set -eu
trap 'rm -f $remote /tmp/flab-artifacts.paths /tmp/flab-artifacts.actual /tmp/flab-artifacts.web /tmp/flab-artifacts.group' EXIT
out=`$(sha256sum -c $remote) || { printf '%s\n' "`$out" | grep -v ': OK`$' >&2; exit 1; }
awk '{ print `$2 }' $remote > /tmp/flab-artifacts.paths
find /www/flab -type f | sort > /tmp/flab-artifacts.actual
grep '^/www/flab/' /tmp/flab-artifacts.paths | sort > /tmp/flab-artifacts.web
if ! cmp /tmp/flab-artifacts.web /tmp/flab-artifacts.actual; then
  echo 'Installed /www/flab file set differs from the artifact manifest.' >&2
  diff -u /tmp/flab-artifacts.web /tmp/flab-artifacts.actual >&2 || true
  exit 1
fi
check_group() {
  dir="`$1"; pattern="`$2"
  find "`$dir" -maxdepth 1 -type f -name "`$pattern" | sort > /tmp/flab-artifacts.actual
  grep "^`$dir/" /tmp/flab-artifacts.paths | sort > /tmp/flab-artifacts.group
  if ! cmp /tmp/flab-artifacts.group /tmp/flab-artifacts.actual; then
    echo "Installed artifact group differs from the manifest: `$dir" >&2
    diff -u /tmp/flab-artifacts.group /tmp/flab-artifacts.actual >&2 || true
    exit 1
  fi
}
check_group /usr/share/rpcd/ucode 'flab.*.uc'
check_group /usr/share/ucode/flab '*.uc'
check_group /usr/share/rpcd/acl.d 'flab-*.json'
"@ | Write-Host
    }
    finally {
        Remove-Item -LiteralPath $local -ErrorAction SilentlyContinue
    }
}

function Invoke-Remote {
    <#
    .SYNOPSIS
    Runs a POSIX shell script on the router over SSH and returns its output.
    .DESCRIPTION
    Normalizes line endings to LF (BusyBox sh rejects CRLF) and throws on a nonzero exit code.
    .PARAMETER Script
    Shell script text.
    .OUTPUTS
    The output lines of the script.
    #>
    param([Parameter(Mandatory)][string]$Script)

    $out = ssh $Router ($Script -replace "`r`n", "`n")
    if ($LASTEXITCODE -ne 0) { throw "Remote command failed with exit code $LASTEXITCODE" }
    return $out
}

function Invoke-Native {
    <#
    .SYNOPSIS
    Runs a native command, returns its output lines and throws on a nonzero exit code.
    .DESCRIPTION
    Checks the native exit status immediately, including Git operations used by release recovery.
    .PARAMETER File
    The program.
    .PARAMETER Arguments
    Its arguments.
    .OUTPUTS
    The output lines.
    #>
    param([Parameter(Mandatory)][string]$File, [string[]]$Arguments = @())

    $out = & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
    return $out
}

function Invoke-Retry {
    <#
    .SYNOPSIS
    Runs a script block and retries it after a pause when it throws, for calls over a network that may drop.
    .DESCRIPTION
    Use it only for calls that are safe to repeat (reads, a push). Rethrows the last error after the last attempt.
    .PARAMETER Script
    The script block; its output is returned.
    .PARAMETER Attempts
    Number of tries.
    .PARAMETER DelaySeconds
    Pause between tries.
    .OUTPUTS
    The output of the script block.
    #>
    param([Parameter(Mandatory)][scriptblock]$Script, [int]$Attempts = 6, [int]$DelaySeconds = 10)

    for ($try = 1; ; $try++) {
        try { return & $Script }
        catch {
            if ($try -ge $Attempts) { throw }
            Write-Warning "$($_.Exception.Message) (attempt $try of $Attempts); retrying in $DelaySeconds s"
            Start-Sleep -Seconds $DelaySeconds
        }
    }
}

function Wait-Objects {
    <#
    .SYNOPSIS
    Waits until rpcd serves exactly the expected flab.* ubus objects (none when the list is empty).
    .DESCRIPTION
    rpcd restarts during package scripts, but ubus registration can finish a moment later.
    Throws with the difference when they are not as expected after the timeout.
    .PARAMETER Expected
    The ubus object names that must exist, for example flab.wifi.
    .PARAMETER TimeoutSeconds
    How long to keep polling.
    #>
    param([string[]]$Expected = @(), [int]$TimeoutSeconds = 20)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        $actual = @(Invoke-Remote 'ubus list | grep "^flab\." || true' | Where-Object { $_ } | Sort-Object)
        $diff = Compare-Object @($Expected | Sort-Object) $actual
        if (-not $diff) { return }
        Start-Sleep -Seconds 1
    } while ((Get-Date) -lt $deadline)
    throw "ubus objects differ after $TimeoutSeconds s ('<=' expected but missing, '=>' present but unexpected): $(($diff | ForEach-Object { $_.SideIndicator + ' ' + $_.InputObject }) -join ', ')"
}

function Get-LocalPluginNames {
    <#
    .SYNOPSIS
    Returns the ubus object names (flab.*) of the rpcd plugins in the working tree.
    .DESCRIPTION
    One per rpcd/ucode/flab.*.uc file.
    .OUTPUTS
    Plugin names such as flab.wifi.
    #>
    return @(Get-ChildItem (Join-Path (Join-Path $root 'rpcd') 'ucode') -Filter 'flab.*.uc' | ForEach-Object { $_.BaseName })
}

function Get-InstalledFlabVersion {
    <#
    .SYNOPSIS
    Returns the installed flab-ui metapackage with its version, for example flab-ui-0.2.3-r1.
    .DESCRIPTION
    Reads the first line of apk list on the router; empty when flab-ui is not installed.
    .OUTPUTS
    String.
    #>
    return (Invoke-Remote 'apk list -I flab-ui 2>/dev/null | head -n 1') -replace '^(\S+).*$', '$1'
}

function Get-InstalledFlabPackages {
    <#
    .SYNOPSIS
    Returns the installed flab-ui package names.
    .DESCRIPTION
    Reads apk's installed package names and accepts only the metapackage, base package and feature-module names.
    .OUTPUTS
    Installed flab-ui package names without versions.
    #>
    $names = @(Invoke-Remote "apk info 2>/dev/null | grep -E '^flab-ui($|-(base|(mod|i18n)-[A-Za-z0-9-]+)$)' || true" |
        Where-Object { $_ } |
        Sort-Object -Unique)
    foreach ($name in $names) {
        if ($name -notmatch '^flab-ui(?:-base|-(?:mod|i18n)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)?$') {
            throw "Router returned an invalid installed package name: '$name'."
        }
    }
    return $names
}

function Test-FlabRemoved {
    <#
    .SYNOPSIS
    Verifies that flab-ui packages, runtime objects and owned files are absent from the router.
    .DESCRIPTION
    Checks the package database, waits for rpcd object removal and rejects any remaining web, backend, ACL or
    temporary package files.
    .PARAMETER ObjectTimeoutSeconds
    How long to wait for rpcd's ubus objects to disappear.
    #>
    param([int]$ObjectTimeoutSeconds = 20)

    $packages = @(Get-InstalledFlabPackages)
    if ($packages) { throw "flab-ui packages remain installed: $($packages -join ', ')" }

    Wait-Objects -TimeoutSeconds $ObjectTimeoutSeconds

    $leftovers = @(Invoke-Remote @'
for path in /www/flab /usr/share/ucode/flab; do
  [ ! -e "$path" ] || printf '%s\n' "$path"
done
[ ! -d /usr/share/rpcd/ucode ] || find /usr/share/rpcd/ucode -maxdepth 1 -type f -name 'flab.*.uc' -print
[ ! -d /usr/share/rpcd/acl.d ] || find /usr/share/rpcd/acl.d -maxdepth 1 -type f -name 'flab-*.json' -print
find /tmp -maxdepth 1 -type f \( -name 'flab-ui-*.apk' -o -name 'flab-ui-*.apk.sha256' \) -print 2>/dev/null
'@ | Where-Object { $_ })
    if ($leftovers) { throw "flab-ui files remain on the router: $($leftovers -join ', ')" }
}

function Remove-FlabPackages {
    <#
    .SYNOPSIS
    Completely removes flab-ui from the router.
    .DESCRIPTION
    Removes the metapackage and every independently installed base or feature package, cleans flab-owned paths left
    by development syncs, restarts rpcd and verifies the complete removal.
    #>
    $packages = @(Get-InstalledFlabPackages)
    $remove = if ($packages) { "apk del $($packages -join ' ')" } else { ':' }
    # Sync can install files without apk ownership, so removal must clean those paths after the package transaction.
    Invoke-Remote @"
set -e
$remove
rm -rf /www/flab /usr/share/ucode/flab
[ ! -d /usr/share/rpcd/ucode ] || find /usr/share/rpcd/ucode -maxdepth 1 -type f -name 'flab.*.uc' -exec rm -f {} +
[ ! -d /usr/share/rpcd/acl.d ] || find /usr/share/rpcd/acl.d -maxdepth 1 -type f -name 'flab-*.json' -exec rm -f {} +
rm -f /tmp/flab-ui-*.apk /tmp/flab-ui-*.apk.sha256
/etc/init.d/rpcd restart
"@ | Write-Host
    Test-FlabRemoved
    if ($packages) {
        Write-Host "Removed $($packages -join ', '); no flab-ui package, file or ubus object is left."
    }
    else {
        Write-Host 'flab-ui was not installed; verified no flab-ui package, file or ubus object is present.'
    }
}
#endregion

#region Release
function Start-HostedRelease {
    <#
    .SYNOPSIS
    Dispatches the hosted build-and-release workflow and waits for it to finish.
    .DESCRIPTION
    Validates that main is clean and pushed, verifies the release notes and tag, then asks GitHub Actions to build and
    smoke-test the APK set, attest provenance, tag, publish the GitHub release and update the packages feed. Dry runs
    stop after the hosted APK build and container smoke test. The local workstation needs Git and gh only.
    #>
    if (-not $Version) { throw '-Version is required for Release.' }
    if (-not $NotesFile) { throw '-NotesFile containing the release changelog is required for Release.' }
    $notesPath = (Resolve-Path -LiteralPath $NotesFile).Path
    $notesRelative = [IO.Path]::GetRelativePath($root, $notesPath).Replace('\', '/')
    if ($notesRelative.StartsWith('../') -or $notesRelative -eq '..') { throw '-NotesFile must be inside the repository.' }
    if (-not [IO.File]::ReadAllText($notesPath).Trim()) { throw '-NotesFile must contain a nonempty release changelog.' }
    if ((Invoke-Native git @('-C', $root, 'branch', '--show-current')) -ne 'main') { throw 'Release from the main branch.' }
    if (Invoke-Native git @('-C', $root, 'status', '--porcelain')) { throw 'The working tree is not clean.' }
    # The hosted workflow reads the notes from its own checkout, so the file must be committed.
    $null = Invoke-Native git @('-C', $root, 'ls-files', '--error-unmatch', '--', $notesRelative)
    $sourceHead = Invoke-Native git @('-C', $root, 'rev-parse', 'HEAD')
    $null = Invoke-Native git @('-C', $root, 'fetch', '--quiet', 'origin', 'main')
    if ($sourceHead -ne (Invoke-Native git @('-C', $root, 'rev-parse', 'origin/main'))) {
        throw 'main is not the same as origin/main: push or pull first.'
    }
    if (-not $DryRun) {
        $tag = "v$Version"
        if (Invoke-Native git @('-C', $root, 'tag', '--list', $tag)) { throw "The tag $tag already exists." }
        if (Invoke-Native git @('-C', $root, 'ls-remote', '--tags', 'origin', "refs/tags/$tag")) {
            throw "The tag $tag already exists on origin."
        }
    }
    $null = Invoke-Native gh @('auth', 'status')

    $requestedAfter = [DateTime]::UtcNow.AddSeconds(-10)
    $null = Invoke-Native gh @(
        'workflow', 'run', 'release.yml', '--ref', 'main',
        '-f', "version=$Version",
        '-f', "notes_file=$notesRelative",
        '-f', "amend=$($Amend.IsPresent.ToString().ToLowerInvariant())",
        '-f', "draft=$($Draft.IsPresent.ToString().ToLowerInvariant())",
        '-f', "dry_run=$($DryRun.IsPresent.ToString().ToLowerInvariant())"
    )

    $run = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $runsJson = (Invoke-Retry { Invoke-Native gh @(
            'run', 'list', '--workflow', 'release.yml', '--branch', 'main',
            '--event', 'workflow_dispatch', '--limit', '10', '--json', 'databaseId,createdAt'
        ) }) -join "`n"
        $run = @($runsJson | ConvertFrom-Json) | Where-Object {
            $createdAt = if ($_.createdAt -is [DateTime]) {
                ([DateTime]$_.createdAt).ToUniversalTime()
            }
            else {
                [DateTimeOffset]::Parse(
                    $_.createdAt,
                    [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::RoundtripKind
                ).UtcDateTime
            }
            $createdAt -ge $requestedAfter
        } | Sort-Object createdAt -Descending | Select-Object -First 1
        if (-not $run) { Start-Sleep -Milliseconds 1000 }
    } while (-not $run -and [DateTime]::UtcNow -lt $deadline)
    if (-not $run) { throw 'GitHub accepted the release request, but the workflow run could not be found.' }

    Write-Host "Hosted release run: https://github.com/formicalab/flab-ui/actions/runs/$($run.databaseId)"
    # Polled instead of `gh run watch`, which dies with the first dropped connection although the run carries on.
    do {
        $info = (Invoke-Retry { Invoke-Native gh @('run', 'view', "$($run.databaseId)", '--json', 'status,conclusion,url') }) -join "`n" | ConvertFrom-Json
        if ($info.status -ne 'completed') { Start-Sleep -Seconds 15 }
    } while ($info.status -ne 'completed')
    if ($info.conclusion -ne 'success') { throw "The hosted release run ended with '$($info.conclusion)': $($info.url)" }
    Write-Host "Hosted release completed: $($info.url)"
    if (-not $DryRun) {
        $null = Invoke-Retry { Invoke-Native git @('-C', $root, 'fetch', '--quiet', '--tags', 'origin') }
        Sync-PackagesCheckout
    }
}

function Sync-PackagesCheckout {
    <#
    .SYNOPSIS
    Fast-forwards the local packages checkout to the feed branch that the release workflow just rewrote.
    .DESCRIPTION
    With -Amend the workflow force-pushes an amended package commit, so the local checkout is left on the commit it
    replaced. The local branch is reset to the remote one, but only when the checkout is clean and the two differ in the
    package directory alone (the Makefile, and the feed files the workflow copies from the source, such as ACL files);
    anything else is somebody's work and is left for a person to reconcile.
    #>
    if (-not (Test-Path (Join-Path $PackagesDir '.git'))) { Write-Warning "No packages checkout at $PackagesDir; not updated."; return }
    $branch = Invoke-Native git @('-C', $PackagesDir, 'branch', '--show-current')
    if (Invoke-Native git @('-C', $PackagesDir, 'status', '--porcelain')) { throw "The packages checkout $PackagesDir has uncommitted changes; update it by hand." }
    $null = Invoke-Retry { Invoke-Native git @('-C', $PackagesDir, 'fetch', '--quiet', $Remote, $branch) }
    $changed = @(Invoke-Native git @('-C', $PackagesDir, 'diff', '--name-only', 'HEAD', "$Remote/$branch"))
    if ($changed | Where-Object { $_ -notlike 'admin/flab-ui/*' }) {
        throw "The packages checkout differs from $Remote/$branch beyond the package directory ($($changed -join ', ')); reconcile it by hand."
    }
    $null = Invoke-Native git @('-C', $PackagesDir, 'reset', '--hard', '--quiet', "$Remote/$branch")
    Write-Host "Packages checkout is now at $Remote/$branch."
}

function Get-NextVersion {
    <#
    .SYNOPSIS
    The patch version after the highest v<major>.<minor>.<patch> tag on origin.
    .DESCRIPTION
    Fetches the tags from origin first; used by Cut when -Version is omitted. Throws when there is no version tag.
    .OUTPUTS
    String.
    #>
    $null = Invoke-Retry { Invoke-Native git @('-C', $root, 'fetch', '--quiet', '--tags', 'origin') }
    $latest = @(Invoke-Native git @('-C', $root, 'tag', '--list', 'v*')) |
        Where-Object { $_ -match '^v\d+\.\d+\.\d+$' } |
        ForEach-Object { [version]$_.Substring(1) } | Sort-Object -Descending | Select-Object -First 1
    if (-not $latest) { throw 'No version tag found; give -Version.' }
    return '{0}.{1}.{2}' -f $latest.Major, $latest.Minor, ($latest.Build + 1)
}

function Get-RepoSlug {
    <#
    .SYNOPSIS
    Returns origin's GitHub repository as owner/name.
    .DESCRIPTION
    Derived from the origin URL (HTTPS or SSH form), for gh --repo and archive URLs.
    .OUTPUTS
    String.
    #>
    return (Invoke-Native git @('-C', $root, 'remote', 'get-url', 'origin')) -replace '^.*github\.com[:/]', '' -replace '\.git$', ''
}

function Get-LatestReleaseVersion {
    <#
    .SYNOPSIS
    Returns the version (without leading v) of the latest published GitHub release.
    .DESCRIPTION
    Queries GitHub Releases through gh so -Action Deploy works without -Version when deploying the latest CI-built set.
    .OUTPUTS
    String.
    #>
    $slug = Get-RepoSlug
    $tag = (Invoke-Retry { Invoke-Native gh @('release', 'view', '--repo', $slug, '--json', 'tagName', '--jq', '.tagName') }) -join ''
    if ($tag -notmatch '^v(\d+\.\d+\.\d+)$') {
        throw "Latest GitHub release tag '$tag' is not a v<major>.<minor>.<patch> tag."
    }
    return $Matches[1]
}

function Install-Release {
    <#
    .SYNOPSIS
    Installs the published CI-built apks of v<Version> on the router and checks the result.
    .DESCRIPTION
    Resolves -Version from the latest published GitHub release when omitted, downloads the release assets, verifies
    every apk against the release's SHA-256 checksum file, replaces the installed flab-ui packages, waits for the
    tag's rpcd objects, verifies HTTPS access, and compares every installed file hash when the working tree matches
    v<Version>.
    #>
    if (-not $script:Version) { $script:Version = Get-LatestReleaseVersion }
    $tag = "v$Version"
    $localTag = [bool](Invoke-Native git @('-C', $root, 'tag', '--list', $tag))
    $expected = if ($localTag) {
        @(Invoke-Native git @('-C', $root, 'ls-tree', '-r', '--name-only', $tag, 'rpcd/ucode') |
            Where-Object { $_ -match '^rpcd/ucode/(flab\.[A-Za-z0-9_-]+)\.uc$' } |
            ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_) })
    }
    else {
        Get-LocalPluginNames
    }
    if (-not $expected) { throw "No rpcd plugins found for $tag." }
    $dir = Join-Path ([IO.Path]::GetTempPath()) "flab-release-$Version"
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
    $null = New-Item $dir -ItemType Directory
    try {
        $null = Invoke-Retry { Invoke-Native gh @('release', 'download', $tag, '--dir', $dir, '--clobber') }
        $sums = Get-ChildItem $dir -Filter '*.sha256' -File | ForEach-Object { Get-Content $_ } | Where-Object { $_ -match '^[0-9a-f]{64}\s+\S+$' }
        $apks = @(Get-ChildItem $dir -Filter '*.apk' -File)
        if ($apks.Count -lt 2) { throw 'The release has no complete apk set.' }
        # Every apk must appear in the release's checksum file and match it before anything is installed.
        foreach ($apk in $apks) {
            $line = $sums | Where-Object { ($_ -split '\s+', 2)[1].TrimStart('*') -eq $apk.Name } | Select-Object -First 1
            if (-not $line) { throw "No checksum for $($apk.Name)." }
            if ((Get-FileHash $apk.FullName -Algorithm SHA256).Hash.ToLower() -ne ($line -split '\s+')[0]) { throw "Checksum mismatch for $($apk.Name)." }
        }
        Write-Host "Installing $($apks.Count) release apks of $tag on the router..."
        Remove-FlabPackages
        scp -O -q $apks.FullName "${Router}:/tmp/"
        if ($LASTEXITCODE -ne 0) { throw "scp failed with exit code $LASTEXITCODE" }
        Invoke-Remote @"
set -e
trap 'rm -f /tmp/flab-ui-*.apk' EXIT
apk add --allow-untrusted /tmp/flab-ui-*.apk
"@ | Write-Host
        Wait-Objects -Expected $expected
        # Compare installed file hashes against the working tree when the checkout is clean at v<Version>.
        if ($localTag -and -not (Invoke-Native git @('-C', $root, 'status', '--porcelain'))) {
            $headSha = (Invoke-Native git @('-C', $root, 'rev-parse', 'HEAD')) -join ''
            $tagSha = (Invoke-Native git @('-C', $root, 'rev-parse', "$tag^{}")) -join ''
            if ($headSha -eq $tagSha) {
                $artifacts = @(Test-ArtifactContract)
                Test-InstalledArtifacts -Entries $artifacts -FromFeed
            }
        }
        $installed = Get-InstalledFlabVersion
        if ($installed -ne "flab-ui-$Version-r1") { throw "The router reports '$installed', not flab-ui-$Version-r1." }
        $hostName = Test-FlabPage
        Write-Host "Router runs $installed ($($expected.Count) rpcd objects). Open https://$hostName/flab/ and sign in as root."
    }
    finally { Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue }
}

function Invoke-Cut {
    <#
    .SYNOPSIS
    Cuts a release end to end: commit, push, hosted release, local packages checkout, optional router install, check.
    .DESCRIPTION
    The version is -Version, else the patch after the latest tag. The CHANGELOG.md section of that version must already
    exist (it is the release notes). Pending working-tree changes are committed with -Message and pushed. -DryRun
    runs the hosted build only and touches nothing.
    #>
    if ((Invoke-Native git @('-C', $root, 'branch', '--show-current')) -ne 'main') { throw 'Cut from the main branch.' }
    if (-not $script:Version) { $script:Version = Get-NextVersion }
    $script:Amend = [switch]$true
    $script:NotesFile = Join-Path $root 'CHANGELOG.md'
    Write-Host "Cutting v$Version$(if ($DryRun) { ' (dry run)' })."
    if (-not $DryRun) {
        if ([IO.File]::ReadAllText((Join-Path $root 'CHANGELOG.md')) -notmatch "(?m)^## $([regex]::Escape($Version)) ") {
            throw "CHANGELOG.md has no '## $Version' section: write the release notes first."
        }
        if (Invoke-Native git @('-C', $root, 'status', '--porcelain')) {
            if (-not $Message) { throw 'The working tree has uncommitted changes: give -Message to commit them.' }
            $null = Invoke-Native git @('-C', $root, 'add', '-A')
            $null = Invoke-Native git @('-C', $root, 'commit', '--quiet', '-m', $Message)
        }
    }
    # Before anything is pushed or tagged: the feed Makefile (written by hand, not by the workflow) must install every
    # file of the tree about to be released, or the apks would silently lack it and need another release.
    $branch = Invoke-Native git @('-C', $PackagesDir, 'branch', '--show-current')
    $null = Invoke-Retry { Invoke-Native git @('-C', $PackagesDir, 'fetch', '--quiet', $Remote, $branch) }
    $feedMakefile = (Invoke-Native git @('-C', $PackagesDir, 'show', "$Remote/${branch}:admin/flab-ui/Makefile")) -join "`n"
    $problems = @(Get-FeedProblems -Ref 'HEAD' -MakefileText $feedMakefile)
    if ($problems) { throw "The feed Makefile ($Remote/$branch) does not match the source; fix it in the packages repository first:`n  $($problems -join "`n  ")" }
    if (-not $DryRun) {
        $null = Invoke-Retry { Invoke-Native git @('-C', $root, 'fetch', '--quiet', 'origin', 'main') }
        if ([int](Invoke-Native git @('-C', $root, 'rev-list', '--count', 'HEAD..origin/main')) -gt 0) { throw 'origin/main has commits that are not here: pull first.' }
        if ([int](Invoke-Native git @('-C', $root, 'rev-list', '--count', 'origin/main..HEAD')) -gt 0) {
            $null = Invoke-Retry { Invoke-Native git @('-C', $root, 'push', '--quiet', 'origin', 'main') }
        }
    }
    Start-HostedRelease
    if ($DryRun) { return }
    if ($Install) { Install-Release }
    Test-Consistency -NoRouter:(-not $Install)
    Write-Host "v$Version is released: https://github.com/formicalab/flab-ui/releases/tag/v$Version"
}
#endregion

#region Sync
function Sync-Router {
    <#
    .SYNOPSIS
    Copies the working tree's web files (and, with -Backend, the rpcd files) to the installed package on the router, without building an apk.
    .DESCRIPTION
    A fast loop for editing pages. The router's /www/flab is replaced by a copy of www/ (files that no longer exist
    locally disappear). The browser notices the new files by itself the next time the page starts (core/freshness.js).
    With -Backend, rpcd/ is copied to the places the package installs it and rpcd is reloaded; do that only when no
    configuration apply is waiting for confirmation, because the rollback timer lives in rpcd's memory. The flab
    plugins, libraries and ACL files on the router are replaced as a set, so files removed from rpcd/ disappear too.
    The result is not an installed package version: use Deploy for that.
    #>
    $artifacts = @(Test-ArtifactContract)
    $work = Join-Path ([IO.Path]::GetTempPath()) ("flab-sync-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $work | Out-Null
    try {
        $webTar = Join-Path $work 'web.tar'
        $null = Invoke-Native tar @('--format', 'ustar', '-cf', $webTar, '-C', (Join-Path $root 'www'), '.')
        scp -O -q $webTar "${Router}:/tmp/flab-web.tar"
        if ($LASTEXITCODE -ne 0) { throw "scp failed with exit code $LASTEXITCODE" }
        $backendScript = ''
        if ($Backend) {
            # Stage the manifest's non-web files under their install paths. Only file entries go into the tar: a
            # Windows tar records every directory as 0777, and extracting such entries could widen the permissions
            # of the router's existing /usr directories.
            $stage = Join-Path $work 'stage'
            $staged = foreach ($entry in @($artifacts | Where-Object { $_.Target -notlike '/www/flab/*' })) {
                $relative = $entry.Target.TrimStart('/')
                $destination = Join-Path $stage $relative
                New-Item -ItemType Directory (Split-Path $destination -Parent) -Force | Out-Null
                if ($entry.Target -like '/usr/share/rpcd/acl.d/flab-*.json') {
                    # The packages tree keeps ACL copies with LF line endings; do the same here.
                    $text = Read-LfText $entry.Source
                    [IO.File]::WriteAllText($destination, $text, [Text.UTF8Encoding]::new($false))
                }
                else {
                    Copy-Item -LiteralPath $entry.Source -Destination $destination
                }
                $relative
            }
            $backendTar = Join-Path $work 'backend.tar'
            $null = Invoke-Native tar (@('--format', 'ustar', '-cf', $backendTar, '-C', $stage) + @($staged))
            scp -O -q $backendTar "${Router}:/tmp/flab-backend.tar"
            if ($LASTEXITCODE -ne 0) { throw "scp failed with exit code $LASTEXITCODE" }
            $backendScript = @'
mkdir -p /usr/share/rpcd/ucode /usr/share/ucode/flab /usr/share/rpcd/acl.d
find /usr/share/rpcd/ucode -maxdepth 1 -type f -name 'flab.*.uc' -exec rm -f {} +
find /usr/share/ucode/flab -maxdepth 1 -type f -name '*.uc' -exec rm -f {} +
find /usr/share/rpcd/acl.d -maxdepth 1 -type f -name 'flab-*.json' -exec rm -f {} +
tar -xof /tmp/flab-backend.tar -C /
chmod 0644 /usr/share/rpcd/acl.d/flab-*.json /usr/share/rpcd/ucode/flab.*.uc /usr/share/ucode/flab/*.uc
rm -f /tmp/flab-backend.tar
/etc/init.d/rpcd restart
'@
        }
        # Extract beside the live folder and rename, so a request never sees a half-copied tree.
        Invoke-Remote @"
set -e
rm -rf /www/flab.new /www/flab.old
mkdir /www/flab.new
tar -xof /tmp/flab-web.tar -C /www/flab.new
chmod -R u=rwX,go=rX /www/flab.new
[ ! -d /www/flab ] || mv /www/flab /www/flab.old
mv /www/flab.new /www/flab
rm -rf /www/flab.old /tmp/flab-web.tar
$backendScript
"@ | Write-Host
    }
    finally {
        Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($Backend) {
        Wait-Objects -Expected (Get-LocalPluginNames)
        Test-InstalledArtifacts -Entries $artifacts
    }
    $hostName = Test-FlabPage
    Write-Host "Synchronized. Reload https://$hostName/flab/ (the page refreshes its cached files when it starts)."
}
#endregion

#region Check
function Get-MakeVariable {
    <#
    .SYNOPSIS
    Reads a PKG_* variable of a Makefile text, or $null when it is not set exactly once.
    .DESCRIPTION
    Matches "NAME:=value" lines, with LF or CRLF endings.
    .PARAMETER Text
    Makefile text.
    .PARAMETER Name
    Variable name.
    .OUTPUTS
    The trimmed value, or $null.
    #>
    param([string]$Text, [string]$Name)

    $found = [regex]::Matches($Text, "(?m)^${Name}:=(.*?)\r?$")
    if ($found.Count -ne 1) { return $null }
    return $found[0].Groups[1].Value.Trim()
}

function Get-FeedProblems {
    <#
    .SYNOPSIS
    Compares what the feed Makefile installs with what the source tree contains; returns a list of problems.
    .DESCRIPTION
    The release workflow updates only the version fields and the ACL files of the feed package. Which pages,
    stylesheets, rpcd plugins, ACL files and module manifests each package installs, and which module packages exist,
    is written by hand in the Makefile, so a new file in the source is silently left out of every package until the
    Makefile names it. This reads the source from a Git tree (a tag or HEAD) and reports, for each kind of file, what
    the tree has and the Makefile does not install (it would be missing from the apks) and the reverse (the build
    would fail). With -FeedAclDir it also reports ACL files of the feed that differ from the tree's.
    .PARAMETER Ref
    Git tree-ish of this repository that holds the source: a tag, or HEAD.
    .PARAMETER MakefileText
    Text of the feed's admin/flab-ui/Makefile.
    .PARAMETER FeedAclDir
    Optional folder of the feed's ACL files to compare byte for byte (line endings aside) with rpcd/acl.d of the tree.
    .OUTPUTS
    Strings, one per problem; none when everything agrees.
    #>
    param([Parameter(Mandatory)][string]$Ref, [Parameter(Mandatory)][string]$MakefileText, [string]$FeedAclDir)

    $paths = @(Invoke-Native git @('-C', $root, 'ls-tree', '-r', '--name-only', $Ref))
    # The names found by a pattern in the paths, with the first capture group as the name.
    $fromPaths = { param($Pattern) @($paths | Where-Object { $_ -match $Pattern } | ForEach-Object { [regex]::Match($_, $Pattern).Groups[1].Value } | Sort-Object -Unique) }
    # The names a Makefile pattern mentions, plus the space-separated lists of the macro calls (group numbers in $Groups).
    $mentions = { param($Pattern) @([regex]::Matches($MakefileText, $Pattern) | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique) }
    $words = { param($Calls, $Group) @($Calls | ForEach-Object { $_.Groups[$Group].Value -split '\s+' } | Where-Object { $_ }) }
    $backend = [regex]::Matches($MakefileText, 'Install/FlabBackend,\$\(1\),([^,]*),([^)]*)\)')
    $frontend = [regex]::Matches($MakefileText, 'Install/FlabFrontend,\$\(1\),([^,]*),([^)]*)\)')
    $defined = & $mentions '(?m)^define Package/flab-ui-mod-([a-z0-9-]+)\s*$'
    $built = & $mentions 'BuildPackage,flab-ui-mod-([a-z0-9-]+)\)'
    $meta = [regex]::Match($MakefileText, '(?s)define Package/flab-ui\r?\n(.*?)\r?\nendef').Groups[1].Value
    $depended = @([regex]::Matches($meta, '\+flab-ui-mod-([a-z0-9-]+)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)

    # Each row: what it is, the names the source tree has, the names the Makefile installs.
    $kinds = @(
        @('rpcd plugin (rpcd/ucode/flab.*.uc)', (& $fromPaths '^rpcd/ucode/flab\.([A-Za-z0-9_-]+)\.uc$'),
            @((@(& $mentions 'rpcd/ucode/flab\.([A-Za-z0-9_-]+)\.uc') + @(& $words $backend 1)) | Sort-Object -Unique)),
        @('ACL file (rpcd/acl.d/flab-*.json)', (& $fromPaths '^rpcd/acl\.d/flab-([A-Za-z0-9_-]+)\.json$'),
            @((@(& $mentions 'acl\.d/flab-([A-Za-z0-9_-]+)\.json') + @(& $words $backend 2)) | Sort-Object -Unique)),
        @('page folder (www/js/pages/*/)', (& $fromPaths '^www/js/pages/([^/]+)/'),
            @((@(& $mentions 'www/js/pages/([A-Za-z0-9_-]+)/') + @(& $words $frontend 1)) | Sort-Object -Unique)),
        @('stylesheet (www/css/*.css)', (& $fromPaths '^www/css/([A-Za-z0-9_-]+\.css)$'),
            @(& $mentions 'www/css/([A-Za-z0-9_-]+\.css)' | Sort-Object -Unique)),
        @('module manifest (www/modules/*.json)', (& $fromPaths '^www/modules/([A-Za-z0-9_-]+)\.json$'),
            @(& $words $frontend 2 | Sort-Object -Unique)),
        @('module package (flab-ui-mod-*) of a manifest', (& $fromPaths '^www/modules/([A-Za-z0-9_-]+)\.json$'), $defined),
        @('module package that is built', $defined, $built),
        @('module package that the flab-ui metapackage depends on', $defined, $depended)
    )
    foreach ($kind in $kinds) {
        $name, $have, $installed = $kind
        foreach ($missing in @($have | Where-Object { $_ -notin $installed })) { "${name}: '$missing' is in the source but the Makefile does not install it" }
        foreach ($extra in @($installed | Where-Object { $_ -notin $have })) { "${name}: the Makefile names '$extra', which the source does not have" }
    }

    if ($FeedAclDir) {
        $treeAcls = @(& $fromPaths '^rpcd/acl\.d/(flab-[A-Za-z0-9_-]+\.json)$')
        foreach ($acl in $treeAcls) {
            $feedFile = Join-Path $FeedAclDir $acl
            if (-not (Test-Path -LiteralPath $feedFile)) { "ACL file $acl is not in the feed"; continue }
            $source = (Invoke-Native git @('-C', $root, 'show', "${Ref}:rpcd/acl.d/$acl")) -join "`n"
            $feed = [IO.File]::ReadAllText($feedFile) -replace "`r`n", "`n"
            if ($source.TrimEnd("`n") -ne $feed.TrimEnd("`n")) { "ACL file $acl in the feed differs from the source" }
        }
        foreach ($stale in @(Get-ChildItem $FeedAclDir -Filter 'flab-*.json' -File | Where-Object { $_.Name -notin $treeAcls })) {
            "ACL file $($stale.Name) is in the feed but not in the source"
        }
    }
}

function Test-Consistency {
    <#
    .SYNOPSIS
    Checks that the package Makefile, the Git tag, the changelog, the GitHub release and the installed apk name the same version.
    .DESCRIPTION
    Prints one line per check and throws when one fails. The network and the router are queried; a router
    that cannot be reached is reported as a failure of that check only.
    .PARAMETER NoRouter
    Skip the check of the router (used by Cut when it did not install anything).
    #>
    param([switch]$NoRouter)

    $makefile = Join-Path (Join-Path (Join-Path $PackagesDir 'admin') 'flab-ui') 'Makefile'
    if (-not (Test-Path $makefile)) { throw "No Makefile at $makefile; set -PackagesDir." }
    $text = [IO.File]::ReadAllText($makefile)
    $version = Get-MakeVariable $text 'PKG_VERSION'
    $release = Get-MakeVariable $text 'PKG_RELEASE'
    $hash = Get-MakeVariable $text 'PKG_HASH'
    $tag = "v$version"
    $apkName = "flab-ui-$version-r$release.apk"
    $state = @{ Failed = 0 }
    function Report([bool]$Ok, [string]$Message) {
        <#
        .SYNOPSIS
        Prints one check result and counts the failures.
        .DESCRIPTION
        Writes "ok" or "FAIL" with the message; Test-Consistency throws at the end when any check failed.
        .PARAMETER Ok
        Whether the check passed.
        .PARAMETER Message
        What was checked.
        #>
        Write-Host ('{0} {1}' -f $(if ($Ok) { '  ok' } else { 'FAIL' }), $Message)
        if (-not $Ok) { $state.Failed++ }
    }
    Report ([bool]($version -and $release -and $hash)) "Makefile (packages checkout): PKG_VERSION=$version PKG_RELEASE=$release; apk $apkName"

    $slug = Get-RepoSlug
    $localTag = [bool](Invoke-Native git @('-C', $root, 'tag', '--list', $tag))
    $remoteTag = [bool](Invoke-Native git @('-C', $root, 'ls-remote', '--tags', 'origin', "refs/tags/$tag"))
    Report ($localTag -and $remoteTag) "Git tag ${tag}: local $localTag, on origin $remoteTag"
    if ($localTag) {
        $ahead = [int](Invoke-Native git @('-C', $root, 'rev-list', '--count', "$tag..HEAD"))
        Write-Host ("  --  source is {0} commit(s) past {1}; those are not in the published apk" -f $ahead, $tag)
        $unclean = [bool](Invoke-Native git @('-C', $root, 'status', '--porcelain'))
        if ($unclean) { Write-Host '  --  the working tree has uncommitted changes' }
    }

    $pkgSource = (Get-MakeVariable $text 'PKG_SOURCE') -replace '\$\(PKG_NAME\)', 'flab-ui' -replace '\$\(PKG_VERSION\)', $version
    $pkgSourceUrl = (Get-MakeVariable $text 'PKG_SOURCE_URL') -replace '\$\(PKG_NAME\)', 'flab-ui' -replace '\$\(PKG_VERSION\)', $version
    $archiveUri = if ($pkgSource -and $pkgSourceUrl) {
        if ($pkgSourceUrl.EndsWith('?')) { "$pkgSourceUrl$pkgSource" }
        else { "$($pkgSourceUrl.TrimEnd('/'))/$pkgSource" }
    }
    else {
        "https://codeload.github.com/$slug/tar.gz/$tag"
    }
    $tarball = Join-Path ([IO.Path]::GetTempPath()) ("flab-ui-check-$PID-" + ($pkgSource ? $pkgSource : "$version.tar.gz"))
    try {
        Invoke-WebRequest -Uri $archiveUri -OutFile $tarball
        $actual = (Get-FileHash $tarball -Algorithm SHA256).Hash.ToLower()
        Report ($actual -eq $hash) "PKG_HASH matches the source archive ($archiveUri)"
    }
    catch { Report $false "PKG_HASH: cannot download ${archiveUri}: $($_.Exception.Message)" }
    finally { Remove-Item $tarball -ErrorAction SilentlyContinue }

    $changelog = [IO.File]::ReadAllText((Join-Path $root 'CHANGELOG.md'))
    Report ($changelog -match "(?m)^## $([regex]::Escape($version)) ") "CHANGELOG.md has a section for $version"

    # The feed must install everything the tag contains, and its ACL files must be the tag's.
    if ($localTag) {
        $feedDir = Join-Path (Split-Path $makefile -Parent) 'files/usr/share/rpcd/acl.d'
        $problems = @(Get-FeedProblems -Ref $tag -MakefileText $text -FeedAclDir $feedDir)
        Report (-not $problems) "feed Makefile and ACL files match what $tag contains"
        $problems | ForEach-Object { Write-Host "        $_" }
    }

    try {
        $assets = @((Invoke-Native gh @('release', 'view', $tag, '--repo', $slug, '--json', 'assets', '--jq', '.assets[].name')))
        Report (($assets -contains $apkName) -and ($assets -contains "$apkName.sha256")) "GitHub release $tag has $apkName and its .sha256"
    }
    catch { Report $false "GitHub release ${tag}: $($_.Exception.Message)" }

    $branch = Invoke-Native git @('-C', $PackagesDir, 'branch', '--show-current')
    $clean = -not (Invoke-Native git @('-C', $PackagesDir, 'status', '--porcelain'))
    $remoteHead = @(Invoke-Native git @('-C', $PackagesDir, 'ls-remote', '--heads', $Remote, "refs/heads/$branch"))
    $pushed = $remoteHead.Count -gt 0 -and (($remoteHead[0] -split '\s+')[0] -eq (Invoke-Native git @('-C', $PackagesDir, 'rev-parse', 'HEAD')))
    Report ($clean -and $pushed) "packages checkout on $branch is clean and equals $Remote/$branch"

    if ($NoRouter) { Write-Host '  --  router not checked' }
    else {
        try {
            $installed = Get-InstalledFlabVersion
            if (-not $installed) { Report $false 'router: flab-ui is not installed' }
            elseif ($installed -eq [IO.Path]::GetFileNameWithoutExtension($apkName)) { Report $true "router has $installed" }
            else { Report $false "router has $installed, the Makefile names $([IO.Path]::GetFileNameWithoutExtension($apkName))" }
        }
        catch { Report $false "router: $($_.Exception.Message)" }
    }

    if ($state.Failed) { throw "$($state.Failed) consistency check(s) failed." }
}

function Test-FeedSubmission {
    <#
    .SYNOPSIS
    Validates the packages checkout and optional upstream submission branch against OpenWrt formality and CI rules.
    .DESCRIPTION
    Runs tools/check-openwrt-feed.mjs against -PackagesDir's working tree (requiring all modules unless -Subset is set
    or the working tree is on -SubmitBranch). When -SubmitBranch exists locally in -PackagesDir on another branch, also
    extracts -SubmitBranch's admin/flab-ui tree and validates both its phased package subset (--subset) and its commit
    range (origin/master..-SubmitBranch) against OpenWrt's FormalityCheck and AI_POLICY.md rules.
    #>
    if (-not (Test-Path (Join-Path $PackagesDir 'admin\flab-ui\Makefile'))) {
        throw "No admin/flab-ui/Makefile under $PackagesDir; set -PackagesDir."
    }
    $checker = Join-Path $root 'tools\check-openwrt-feed.mjs'
    $currentBranch = (Invoke-Native git @('-C', $PackagesDir, 'branch', '--show-current')) -join ''
    $hasSubmit = [bool](git -C $PackagesDir branch --list $SubmitBranch)
    $hasOriginMaster = [bool](git -C $PackagesDir rev-parse --verify --quiet 'origin/master' 2>$null)

    $workArgs = @($checker, '--packages', $PackagesDir, '--source', $root)
    if ($Subset -or $currentBranch -eq $SubmitBranch) { $workArgs += '--subset' }
    if ($currentBranch -eq $SubmitBranch -and $hasOriginMaster) {
        Write-Host "Checking submission branch $SubmitBranch (subset + commits origin/master..$SubmitBranch) in $PackagesDir..."
        $workArgs += @('--commits', "origin/master..$SubmitBranch")
    }
    else {
        Write-Host "Checking feed checkout ($currentBranch) in $PackagesDir..."
    }
    Invoke-Native 'node' $workArgs | Write-Host

    if ($hasSubmit -and $currentBranch -ne $SubmitBranch) {
        $tmpSubmit = Join-Path ([IO.Path]::GetTempPath()) ("flab-submit-check-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory $tmpSubmit | Out-Null
        try {
            $tarFile = Join-Path $tmpSubmit 'submit.tar'
            $null = Invoke-Native git @('-C', $PackagesDir, 'archive', '--format=tar', "--output=$tarFile", $SubmitBranch, 'admin/flab-ui')
            $null = Invoke-Native tar @('-xf', $tarFile, '-C', $tmpSubmit)
            $submitPkgDir = Join-Path $tmpSubmit 'admin\flab-ui'
            if (-not (Test-Path (Join-Path $submitPkgDir 'Makefile'))) {
                throw "Branch $SubmitBranch has no admin/flab-ui/Makefile."
            }

            Write-Host "Checking submission branch $SubmitBranch (--subset$(if ($hasOriginMaster) { " + commits origin/master..$SubmitBranch" }))..."
            $submitArgs = @($checker, '--packages', $PackagesDir, '--package-dir', $submitPkgDir, '--source', $root, '--subset')
            if ($hasOriginMaster) { $submitArgs += @('--commits', "origin/master..$SubmitBranch") }
            Invoke-Native 'node' $submitArgs | Write-Host
        }
        finally {
            Remove-Item -LiteralPath $tmpSubmit -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function Update-SubmitBranch {
    <#
    .SYNOPSIS
    Rebuilds the upstream pull request branch from the released package and checks it.
    .DESCRIPTION
    Takes admin/flab-ui from the released feed branch (-Remote, the branch -PackagesDir is on), commits it alone on the
    current origin/master as -SubmitBranch, authored by PKG_MAINTAINER, and checks it against the release's tag. A branch
    that already holds that package in one commit is left alone, so its sign-off stays. The branch moves only when the
    checks pass, and a replaced tip is kept on <SubmitBranch>-backup-<hash>. AI_POLICY.md lets only the author add
    Signed-off-by, so it prints that command instead of running it. Nothing is pushed.
    #>
    #region Inputs
    $feedBranch = (Invoke-Native git @('-C', $PackagesDir, 'branch', '--show-current')) -join ''
    if (-not $feedBranch -or $feedBranch -eq $SubmitBranch) {
        throw "Check out the released feed branch (flab-ui) in $PackagesDir first."
    }
    $null = Invoke-Retry { Invoke-Native git @('-C', $PackagesDir, 'fetch', '--quiet', 'origin', 'master') }
    $null = Invoke-Retry { Invoke-Native git @('-C', $PackagesDir, 'fetch', '--quiet', $Remote, $feedBranch) }
    $feed = "$Remote/$feedBranch"
    if (Invoke-Native git @('-C', $PackagesDir, 'ls-tree', 'origin/master', 'admin/flab-ui')) {
        throw 'openwrt/packages already has admin/flab-ui: PrepareSubmit only prepares the pull request that adds it.'
    }
    $makefile = (Invoke-Native git @('-C', $PackagesDir, 'show', "${feed}:admin/flab-ui/Makefile")) -join "`n"
    if ($makefile -notmatch '(?m)^PKG_VERSION:=(\d+\.\d+\.\d+)\s*$') { throw "No PKG_VERSION in the Makefile of $feed." }
    $released = $Matches[1]
    if ($makefile -notmatch '(?m)^PKG_MAINTAINER:=([^<\r\n]+?)\s*<([^>\s]+)>') { throw "No PKG_MAINTAINER in the Makefile of $feed." }
    $name = $Matches[1]
    $email = $Matches[2]
    #endregion

    #region Candidate
    $old = if (Invoke-Native git @('-C', $PackagesDir, 'branch', '--list', $SubmitBranch)) {
        (Invoke-Native git @('-C', $PackagesDir, 'rev-parse', $SubmitBranch)) -join ''
    }
    # Rebuilding a branch that already holds this package would only throw its sign-off away.
    $current = $old -and
        ((Invoke-Native git @('-C', $PackagesDir, 'rev-list', '--count', "origin/master..$old")) -join '') -eq '1' -and
        -not (Invoke-Native git @('-C', $PackagesDir, 'diff', '--name-only', $feed, $old, '--', 'admin/flab-ui'))

    $temp = Join-Path ([IO.Path]::GetTempPath()) ('flab-submit-' + [guid]::NewGuid().ToString('N'))
    $tree = Join-Path $temp 'packages'
    $source = Join-Path $temp 'source'
    $null = New-Item -ItemType Directory $source
    try {
        # A separate worktree leaves the checkout, which Cut releases from, where it is.
        $null = Invoke-Native git @('-C', $PackagesDir, 'worktree', 'add', '--quiet', '--detach', $tree, $(if ($current) { $old } else { 'origin/master' }))
        if (-not $current) {
            $null = Invoke-Native git @('-C', $tree, 'checkout', '--quiet', $feed, '--', 'admin/flab-ui')
            $about = @(
                'flab-ui is a lightweight web administration UI for OpenWrt: a static'
                'single-page app served by uhttpd, with rpcd ucode plugins as its backend.'
                'It is an architecture-independent apk, split into a base package (shell,'
                'Overview and System settings), optional feature modules, an Italian'
                'translation and a metapackage that installs every module.'
            ) -join "`n"
            $notes = @(
                'The rpcd ACLs are installed from files/, not from the source archive. The'
                'bundled Tabler, Tabler Icons and qrcode-generator files are MIT licensed'
                'and listed in www/LICENSE.'
            ) -join "`n"
            $null = Invoke-Native git @('-C', $tree, '-c', "user.name=$name", '-c', "user.email=$email", 'commit', '--quiet',
                '-m', 'flab-ui: add new package', '-m', $about, '-m', $notes,
                '-m', "https://github.com/$(Get-RepoSlug)/releases/tag/v$released")
        }
        $candidate = (Invoke-Native git @('-C', $tree, 'rev-parse', 'HEAD')) -join ''

        # The package is checked against the released source, not against whatever the working tree holds by now.
        $archive = Join-Path $temp 'source.tar'
        $null = Invoke-Native git @('-C', $root, 'archive', '--format=tar', "--output=$archive", "v$released")
        $null = Invoke-Native tar @('-xf', $archive, '-C', $source)
        Invoke-Native node @((Join-Path $root 'tools\check-openwrt-feed.mjs'), '--packages', $PackagesDir,
            '--package-dir', (Join-Path $tree 'admin\flab-ui'), '--source', $source, '--subset',
            '--commits', "origin/master..$candidate", '--unsigned') | Write-Host

        if (-not $current) {
            if ($old) {
                $backup = "$SubmitBranch-backup-$($old.Substring(0, 9))"
                $null = Invoke-Native git @('-C', $PackagesDir, 'branch', '--force', $backup, $old)
                Write-Host "The previous $SubmitBranch is kept on $backup."
            }
            $null = Invoke-Native git @('-C', $PackagesDir, 'branch', '--force', $SubmitBranch, $candidate)
        }
    }
    finally {
        if (Test-Path -LiteralPath $tree) { $null = Invoke-Native git @('-C', $PackagesDir, 'worktree', 'remove', '--force', $tree) }
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    }
    #endregion

    #region Next step
    Write-Host "$SubmitBranch $(if ($current) { 'already holds' } else { 'now holds' }) flab-ui $released. Nothing was pushed."
    $message = @(Invoke-Native git @('-C', $PackagesDir, 'log', '-1', '--format=%B', $candidate))
    if ($message -contains "Signed-off-by: $name <$email>") { Write-Host 'It carries your sign-off.'; return }
    Write-Host @"
Review it (git -C "$PackagesDir" show $SubmitBranch), then sign it off yourself:
  git -C "$PackagesDir" switch $SubmitBranch
  git -C "$PackagesDir" -c "user.name=$name" -c user.email=$email commit --amend -s --no-edit
  git -C "$PackagesDir" switch $feedBranch
"@
    #endregion
}
#endregion

#region Actions
if ($MyInvocation.InvocationName -eq '.') { return }
if ($Action -in 'Deploy', 'Sync', 'Check', 'Remove' -or ($Action -eq 'Cut' -and $Install)) { Assert-RouterName }
switch ($Action) {
    'Deploy' { Install-Release }
    'Sync' { Sync-Router }
    'Check' { Test-Consistency }
    'CheckFeed' { Test-FeedSubmission }
    'PrepareSubmit' { Update-SubmitBranch }
    'Remove' { Remove-FlabPackages }
    'Release' { Start-HostedRelease }
    'Cut' { Invoke-Cut }
}
#endregion
