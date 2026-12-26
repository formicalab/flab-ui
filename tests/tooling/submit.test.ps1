#Requires -Version 7.0
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot '..\..\tools\package.ps1') -Action PrepareSubmit

#region Helpers
function Assert-Submit {
    <#
    .SYNOPSIS
    Asserts a PrepareSubmit invariant.
    .DESCRIPTION
    Throws immediately when the branch or the checker call is not what the action promises.
    .PARAMETER Condition
    Whether the invariant holds.
    .PARAMETER Message
    Failure explanation.
    #>
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

$checks = [Collections.Generic.List[string]]::new()
$failChecks = $false

function Invoke-Native {
    <#
    .SYNOPSIS
    Runs Git and tar for real and stands in for the feed checker.
    .DESCRIPTION
    The checker has its own tests (feed.test.mjs); here only its arguments and its failure matter.
    .PARAMETER File
    Program name.
    .PARAMETER Arguments
    Program arguments.
    .OUTPUTS
    The output lines.
    #>
    param([string]$File, [string[]]$Arguments)

    if ($File -eq 'node') {
        $checks.Add($Arguments -join ' ')
        if ($failChecks) { throw 'The checks failed.' }
        return
    }
    $out = & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
    return $out
}

function Invoke-Git {
    <#
    .SYNOPSIS
    Runs Git in a fixture repository.
    .DESCRIPTION
    Fixed identity and no signing or line-ending conversion, whatever the machine's configuration says.
    .PARAMETER Repository
    Fixture repository.
    .PARAMETER Arguments
    Git arguments.
    .OUTPUTS
    The output lines.
    #>
    param([string]$Repository, [Parameter(ValueFromRemainingArguments)][string[]]$Arguments)

    Invoke-Native git (@('-C', $Repository, '-c', 'user.name=Test Person', '-c', 'user.email=test@example.com',
        '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false') + $Arguments)
}

function Publish-Package {
    <#
    .SYNOPSIS
    Releases a version of the fixture package.
    .DESCRIPTION
    Writes the feed Makefile, pushes the feed branch to the fork and tags the source.
    .PARAMETER Release
    Version number.
    #>
    param([string]$Release)

    $null = New-Item -ItemType Directory (Join-Path $PackagesDir 'admin\flab-ui') -Force
    "PKG_VERSION:=$Release`nPKG_MAINTAINER:=Test Person <test@example.com>`n" |
        Set-Content -LiteralPath (Join-Path $PackagesDir 'admin\flab-ui\Makefile') -NoNewline
    Invoke-Git $PackagesDir add admin
    Invoke-Git $PackagesDir commit --quiet -m "flab-ui: update to $Release"
    Invoke-Git $PackagesDir push --quiet fork flab-ui
    Invoke-Git $root tag "v$Release"
}
#endregion

$temp = Join-Path ([IO.Path]::GetTempPath()) ('flab-submit-test-' + [guid]::NewGuid().ToString('N'))
$PackagesDir = Join-Path $temp 'packages'
$Remote = 'fork'
$SubmitBranch = 'flab-ui-submit'
try {
    #region Fixture
    $upstream = Join-Path $temp 'upstream.git'
    $fork = Join-Path $temp 'fork.git'
    $root = Join-Path $temp 'source'
    foreach ($bare in $upstream, $fork) { $null = Invoke-Native git @('init', '--quiet', '--bare', '--initial-branch=master', $bare) }
    foreach ($repository in $PackagesDir, $root) { $null = Invoke-Native git @('init', '--quiet', '--initial-branch=master', $repository) }
    Invoke-Git $root remote add origin https://github.com/formicalab/flab-ui.git
    Invoke-Git $root commit --quiet --allow-empty -m source
    Invoke-Git $PackagesDir config core.autocrlf false
    Invoke-Git $PackagesDir config commit.gpgsign false
    Invoke-Git $PackagesDir remote add origin $upstream
    Invoke-Git $PackagesDir remote add fork $fork
    Invoke-Git $PackagesDir commit --quiet --allow-empty -m upstream
    Invoke-Git $PackagesDir push --quiet origin master
    Invoke-Git $PackagesDir switch --quiet -c flab-ui
    Publish-Package '1.0.0'
    #endregion

    Update-SubmitBranch 6>$null
    $message = (Invoke-Git $PackagesDir log -1 --format=%an%n%ae%n%B $SubmitBranch) -join "`n"
    Assert-Submit ((Invoke-Git $PackagesDir rev-list --count "origin/master..$SubmitBranch") -eq '1') 'The branch is not one commit on upstream.'
    Assert-Submit ($message -like "Test Person`ntest@example.com`nflab-ui: add new package*releases/tag/v1.0.0*") 'Wrong author or message.'
    Assert-Submit ($message -notmatch 'Signed-off-by|Co-authored-by') 'The action added a trailer.'
    Assert-Submit (-not (Invoke-Git $PackagesDir diff --name-only fork/flab-ui $SubmitBranch)) 'The package differs from the release.'
    Assert-Submit ((Invoke-Git $PackagesDir branch --show-current) -eq 'flab-ui') 'The checkout was moved.'
    Assert-Submit ($checks.Count -eq 1 -and $checks[0] -like '*--commits origin/master..* --unsigned') 'The candidate was not checked.'
    Write-Host 'PASS prepare submit: one unsigned commit of the released package'

    Invoke-Git $PackagesDir switch --quiet $SubmitBranch
    Invoke-Git $PackagesDir commit --quiet --amend -s --no-edit
    Invoke-Git $PackagesDir switch --quiet flab-ui
    $signed = Invoke-Git $PackagesDir rev-parse $SubmitBranch
    Update-SubmitBranch 6>$null
    Assert-Submit ((Invoke-Git $PackagesDir rev-parse $SubmitBranch) -eq $signed) 'A signed branch of the same release was rebuilt.'
    Write-Host 'PASS prepare submit: the sign-off survives a rerun'

    Publish-Package '1.0.1'
    $failChecks = $true
    $caught = $false
    try { Update-SubmitBranch 6>$null }
    catch { $caught = $true }
    Assert-Submit ($caught -and (Invoke-Git $PackagesDir rev-parse $SubmitBranch) -eq $signed) 'Failed checks moved the branch.'
    Assert-Submit (@(Invoke-Git $PackagesDir worktree list).Count -eq 1) 'The temporary worktree was left behind.'
    Write-Host 'PASS prepare submit: failed checks leave the branch alone'

    $failChecks = $false
    Update-SubmitBranch 6>$null
    Assert-Submit ((Invoke-Git $PackagesDir show "${SubmitBranch}:admin/flab-ui/Makefile") -contains 'PKG_VERSION:=1.0.1') 'The new release is not on the branch.'
    Assert-Submit ((Invoke-Git $PackagesDir rev-parse "$SubmitBranch-backup-$($signed.Substring(0, 9))") -eq $signed) 'The signed commit was not backed up.'
    Write-Host 'PASS prepare submit: a new release rebuilds the branch and keeps a backup'

    Invoke-Git $PackagesDir push --quiet origin "${SubmitBranch}:master"
    $caught = $false
    try { Update-SubmitBranch 6>$null }
    catch { $caught = $_.Exception.Message -like '*already has admin/flab-ui*' }
    Assert-Submit $caught 'A package that is already upstream was prepared again.'
    Write-Host 'PASS prepare submit: refuses once the package is upstream'
}
finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
