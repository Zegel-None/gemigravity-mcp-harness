[CmdletBinding()]
param(
    [string]$Repo = ".",
    [string]$BaseRef = "HEAD~1",
    [int]$MaxFiles = 12,
    [int]$MaxLines = 400,
    [switch]$PureDelete,
    [switch]$AllowSharedFiles,
    [string]$BuildCmd = "",
    [string]$TypecheckCmd = "",
    [string]$TestCmd = "",
    [string]$BaselineFailFile = "",
    [switch]$RunSemgrep,
    [switch]$SkipGitleaks
)

$ErrorActionPreference = "Continue"
$repoPath = (Resolve-Path $Repo).Path
if ($PureDelete -and $MaxLines -eq 400) { $MaxLines = 800 }

$results = New-Object System.Collections.Generic.List[object]
$allPassed = $true

function Record-Check {
    param([string]$Name, [bool]$Passed, [string]$Detail)
    if (-not $Passed) { $script:allPassed = $false }
    $results.Add([PSCustomObject]@{ check = $Name; status = $(if ($Passed) { "PASS" } else { "FAIL" }); detail = $Detail }) | Out-Null
}

# Verify BaseRef exists
$null = & git -C $repoPath rev-parse --verify $BaseRef 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Error "BaseRef '$BaseRef' not found in $repoPath"
    exit 1
}

# 1. Diff size check
$numstat = & git -C $repoPath diff --numstat $BaseRef
$nameStatus = & git -C $repoPath diff --name-status $BaseRef
$changedFiles = New-Object System.Collections.Generic.List[string]
$totalChangedLines = 0
foreach ($line in $numstat) {
    if ($line -match '^(\d+|-)\t(\d+|-)\t(.+)$') {
        $a = if ($Matches[1] -eq '-') { 0 } else { [int]$Matches[1] }
        $d = if ($Matches[2] -eq '-') { 0 } else { [int]$Matches[2] }
        $totalChangedLines += ($a + $d)
        $changedFiles.Add($Matches[3].Replace('\','/')) | Out-Null
    }
}
$sizeOk = ($changedFiles.Count -le $MaxFiles) -and ($totalChangedLines -le $MaxLines)
Record-Check -Name "diff_size" -Passed $sizeOk -Detail "files=$($changedFiles.Count)/$MaxFiles, lines=$totalChangedLines/$MaxLines"

# 2. Shared-file forbidden zone
if (-not $AllowSharedFiles) {
    $forbidden = New-Object System.Collections.Generic.List[string]
    foreach ($f in $changedFiles) {
        if ($f -match '(^|/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|pyproject\.toml|uv\.lock|poetry\.lock|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|index\.ts|__init__\.py)$' -or
            $f -match '(^|/)\.github/' -or
            $f -match 'migration') {
            $forbidden.Add($f) | Out-Null
        }
    }
    $zoneOk = ($forbidden.Count -eq 0)
    $zoneDetail = if ($zoneOk) { "no forbidden shared files touched" } else { "touched forbidden files: $($forbidden -join ', ')" }
    Record-Check -Name "shared_forbidden_zone" -Passed $zoneOk -Detail $zoneDetail
} else {
    Record-Check -Name "shared_forbidden_zone" -Passed $true -Detail "bypassed via -AllowSharedFiles"
}

# 3. Whitespace / line-ending-only diff check
$wsOnlyFiles = New-Object System.Collections.Generic.List[string]
foreach ($f in $changedFiles) {
    $rawDiff = & git -C $repoPath diff $BaseRef -- $f
    $wsDiff = & git -C $repoPath diff -w --ignore-cr-at-eol $BaseRef -- $f
    if ($rawDiff -and -not $wsDiff) {
        $wsOnlyFiles.Add($f) | Out-Null
    }
}
$wsOk = ($wsOnlyFiles.Count -eq 0)
Record-Check -Name "line_ending_encoding_guard" -Passed $wsOk -Detail $(if ($wsOk) { "no whitespace/CRLF-only file diffs" } else { "whitespace-only diffs: $($wsOnlyFiles -join ', ')" })

# 4. Test-integrity check
$deletedTestFiles = New-Object System.Collections.Generic.List[string]
$modifiedTestFiles = New-Object System.Collections.Generic.List[string]
foreach ($ns in $nameStatus) {
    if ($ns -match '^([AMDTR])\d*\t(.+)$') {
        $st = $Matches[1]
        $fp = $Matches[2].Replace('\','/')
        if ($fp -match '(^|/)(tests?|__tests__)/|(^|/)test_[^/]+\.[^.]+$|(\.|_)(test|spec)\.[^.]+$') {
            if ($st -eq 'D') { $deletedTestFiles.Add($fp) | Out-Null }
            elseif ($st -eq 'M') { $modifiedTestFiles.Add($fp) | Out-Null }
        }
    }
}

$badSkips = New-Object System.Collections.Generic.List[string]
$assertDrop = New-Object System.Collections.Generic.List[string]
foreach ($tf in $modifiedTestFiles) {
    $tdiff = & git -C $repoPath diff -U0 $BaseRef -- $tf
    $addedAsserts = 0
    $removedAsserts = 0
    foreach ($dline in $tdiff) {
        if ($dline.StartsWith("+") -and -not $dline.StartsWith("+++")) {
            if ($dline -match '\.(skip|only)\s*\(|xit\s*\(|xdescribe\s*\(|@pytest\.mark\.(skip|xfail)|#\[ignore\]|\bt\.Skip\s*\(') {
                $badSkips.Add("$tf`: $($dline.Substring(1).Trim())") | Out-Null
            }
            if ($dline -match '\b(expect|assert\w*|assertEqual|assert_eq!|require\.\w+)\b') { $addedAsserts++ }
        } elseif ($dline.StartsWith("-") -and -not $dline.StartsWith("---")) {
            if ($dline -match '\b(expect|assert\w*|assertEqual|assert_eq!|require\.\w+)\b') { $removedAsserts++ }
        }
    }
    if ($addedAsserts -lt $removedAsserts) {
        $assertDrop.Add("$tf (added=$addedAsserts < removed=$removedAsserts)") | Out-Null
    }
}
$testIntOk = ($deletedTestFiles.Count -eq 0) -and ($badSkips.Count -eq 0) -and ($assertDrop.Count -eq 0)
$testIntDetail = if ($testIntOk) {
    "ok (modified test files=$($modifiedTestFiles.Count))"
} else {
    "deleted=[$($deletedTestFiles -join ', ')]; skips=[$($badSkips -join '; ')]; assert_drop=[$($assertDrop -join ', ')]"
}
Record-Check -Name "test_integrity" -Passed $testIntOk -Detail $testIntDetail

# 5. Diff secret scan (gitleaks on staged/changed diff via temp patch or git log)
if (-not $SkipGitleaks -and (Get-Command gitleaks -ErrorAction SilentlyContinue)) {
    $patchFile = Join-Path $env:TEMP ("gate-diff-" + [guid]::NewGuid().ToString("N").Substring(0,8) + ".patch")
    try {
        & git -C $repoPath diff $BaseRef | Out-File -FilePath $patchFile -Encoding utf8
        $glOut = & gitleaks detect --no-git --source $patchFile --no-banner --exit-code 2 2>&1
        $glExit = $LASTEXITCODE
        Record-Check -Name "gitleaks_diff" -Passed ($glExit -eq 0) -Detail $(if ($glExit -eq 0) { "no secrets in diff" } else { "gitleaks exit=$glExit" })
    } finally {
        Remove-Item $patchFile -Force -ErrorAction SilentlyContinue
    }
} else {
    Record-Check -Name "gitleaks_diff" -Passed $true -Detail "skipped"
}

# 6. Optional Build / Typecheck / Test / Semgrep commands
function Run-GateCmd {
    param([string]$Label, [string]$CmdLine)
    if ([string]::IsNullOrWhiteSpace($CmdLine)) { return }
    Push-Location $repoPath
    try {
        $out = & pwsh -NoProfile -Command $CmdLine 2>&1
        $code = $LASTEXITCODE
        $tail = ($out | Select-Object -Last 6) -join " | "
        Record-Check -Name $Label -Passed ($code -eq 0) -Detail "exit=$code; $tail"
    } finally {
        Pop-Location
    }
}

Run-GateCmd -Label "build" -CmdLine $BuildCmd
Run-GateCmd -Label "typecheck" -CmdLine $TypecheckCmd
Run-GateCmd -Label "tests" -CmdLine $TestCmd

if ($RunSemgrep -and (Get-Command semgrep -ErrorAction SilentlyContinue)) {
    Push-Location $repoPath
    try {
        $prevUtf8 = $env:PYTHONUTF8
        $env:PYTHONUTF8 = "1"
        $sgOut = & semgrep scan --baseline-commit $BaseRef --error --quiet 2>&1
        $sgExit = $LASTEXITCODE
        Record-Check -Name "semgrep_baseline" -Passed ($sgExit -eq 0) -Detail "exit=$sgExit"
    } finally {
        $env:PYTHONUTF8 = $prevUtf8
        Pop-Location
    }
}

$results | Format-Table -AutoSize
if ($allPassed) {
    Write-Output "GATE_RESULT=PASS"
    exit 0
} else {
    Write-Output "GATE_RESULT=FAIL"
    exit 1
}
