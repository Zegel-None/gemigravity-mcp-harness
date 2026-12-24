[CmdletBinding()]
param(
    [string]$Repo = ".",
    [string]$OutDir = "",
    [int]$TopN = 30,
    [string]$IgnoreRevs = "",
    [string]$Since = "12 months",
    [string]$PythonVenv = "",
    [switch]$RunTypeChecks
)

$ErrorActionPreference = "Continue"
$repoPath = (Resolve-Path $Repo).Path
$repoName = Split-Path $repoPath -Leaf

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $shaBytes = [System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($repoPath.ToLowerInvariant()))
    $shortHash = ([System.BitConverter]::ToString($shaBytes) -replace "-", "").Substring(0, 8).ToLowerInvariant()
    $OutDir = Join-Path $env:TEMP "debt\$repoName-$shortHash"
}

$rawDir = Join-Path $OutDir "raw"
New-Item -ItemType Directory -Path $rawDir -Force | Out-Null

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$hotspotPy = Join-Path $scriptDir "hotspot.py"
$findings = New-Object System.Collections.Generic.List[object]
$toolStatus = New-Object System.Collections.Generic.List[string]
$warnings = New-Object System.Collections.Generic.List[string]

function Add-Finding {
    param(
        [string]$File,
        [string]$Symbol,
        [string]$Kind,
        [double]$Score,
        [string]$Tool,
        [string]$Confidence,
        [string]$Evidence
    )
    $findings.Add([PSCustomObject]@{
        file       = $File
        symbol     = $Symbol
        kind       = $Kind
        score      = $Score
        tool       = $Tool
        confidence = $Confidence
        evidence   = $Evidence
    }) | Out-Null
}

# 1. Language breakdown (scc or git ls-files fallback)
$languages = @{}
$jsTsFileCount = 0
$pyFileCount = 0
if (Get-Command scc -ErrorAction SilentlyContinue) {
    try {
        $sccOut = Join-Path $rawDir "scc.json"
        & scc -f json --no-cocomo --no-complexity --exclude-dir ".git,node_modules,.venv,venv,dist,build,target,.next,.gitnexus,.beads" $repoPath | Out-File -FilePath $sccOut -Encoding utf8
        $sccData = Get-Content $sccOut -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($entry in $sccData) {
            $languages[$entry.Name] = [int]$entry.Count
            if ($entry.Name -in @("TypeScript", "TSX", "JavaScript", "JSX")) { $jsTsFileCount += [int]$entry.Count }
            if ($entry.Name -eq "Python") { $pyFileCount += [int]$entry.Count }
        }
        $toolStatus.Add("scc: ok")
    } catch {
        $toolStatus.Add("scc: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("scc: missing")
}

if ($jsTsFileCount -eq 0 -and $pyFileCount -eq 0) {
    $allFiles = Get-ChildItem -Path $repoPath -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
        $_.FullName -notmatch '\\(\.git|node_modules|\.venv|venv|dist|build|target|\.next)\\'
    }
    $jsTsFileCount = ($allFiles | Where-Object { $_.Extension -in @('.js','.jsx','.ts','.tsx','.mjs','.cjs') }).Count
    $pyFileCount = ($allFiles | Where-Object { $_.Extension -eq '.py' }).Count
}

# 2. Hotspots (lizard + git churn via hotspot.py)
$hotspotFiles = @{}
$hotspotJson = Join-Path $rawDir "hotspots.json"
$hotspotMd = Join-Path $rawDir "hotspots.md"
if ((Get-Command lizard -ErrorAction SilentlyContinue) -and (Get-Command python -ErrorAction SilentlyContinue)) {
    try {
        $pyArgs = @($hotspotPy, "--repo", $repoPath, "--since", $Since, "--top", $TopN, "--out-json", $hotspotJson, "--out-md", $hotspotMd)
        if (-not [string]::IsNullOrWhiteSpace($IgnoreRevs) -and (Test-Path $IgnoreRevs)) {
            $pyArgs += @("--ignore-revs", $IgnoreRevs)
        }
        $hsOut = & python @pyArgs 2>&1
        $toolStatus.Add("hotspot.py: $hsOut")
        if (Test-Path $hotspotJson) {
            $hsData = Get-Content $hotspotJson -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($h in $hsData.hotspots) {
                $hotspotFiles[$h.file] = $true
                $conf = if ($h.over_threshold) { "high" } else { "medium" }
                Add-Finding -File $h.file -Symbol $h.function -Kind "hotspot" -Score ([double]$h.score) -Tool "lizard+git" -Confidence $conf -Evidence "CCN=$($h.ccn), NLOC=$($h.nloc), args=$($h.params), commits=$($h.commits), churn=$($h.churn_lines)"
            }
        }
    } catch {
        $toolStatus.Add("hotspot.py: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("hotspot.py: skipped (lizard or python missing)")
}

# 3. JS/TS Dead code (knip)
$hasPkgJson = Test-Path (Join-Path $repoPath "package.json")
if ($hasPkgJson -and $jsTsFileCount -gt 0 -and (Get-Command knip -ErrorAction SilentlyContinue)) {
    try {
        $knipOut = Join-Path $rawDir "knip.json"
        Push-Location $repoPath
        try {
            $knipRaw = & knip --reporter json 2>$null
        } finally {
            Pop-Location
        }
        if ($knipRaw) {
            $knipRaw | Out-File -FilePath $knipOut -Encoding utf8
            $knipData = $knipRaw | ConvertFrom-Json
            $unusedFiles = @($knipData.files)
            if ($jsTsFileCount -gt 0 -and ($unusedFiles.Count / $jsTsFileCount) -gt 0.15) {
                $pct = [math]::Round(($unusedFiles.Count / $jsTsFileCount) * 100, 1)
                $warnings.Add("CIRCUIT_BREAKER: knip flagged $($unusedFiles.Count)/$jsTsFileCount ($pct%) unused files (>15%). Fix knip entry/project config before deleting anything!")
            }
            foreach ($uf in ($unusedFiles | Select-Object -First $TopN)) {
                Add-Finding -File ([string]$uf) -Symbol "<file>" -Kind "dead_code_candidate" -Score 70 -Tool "knip" -Confidence "candidate" -Evidence "Flagged as unused file by knip; verify via evidence ladder"
            }
            foreach ($iss in ($knipData.issues | Select-Object -First $TopN)) {
                $f = [string]$iss.file
                foreach ($exp in @($iss.exports)) {
                    Add-Finding -File $f -Symbol ([string]$exp.name) -Kind "dead_code_candidate" -Score 55 -Tool "knip" -Confidence "candidate" -Evidence "Unused export at line $($exp.line)"
                }
                foreach ($dep in @($iss.dependencies)) {
                    Add-Finding -File $f -Symbol ([string]$dep.name) -Kind "unused_dep_candidate" -Score 60 -Tool "knip" -Confidence "candidate" -Evidence "Unused dependency in package.json"
                }
            }
        }
        $toolStatus.Add("knip: ok")
    } catch {
        $toolStatus.Add("knip: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("knip: skipped")
}

# 4. Python Dead code (vulture >= 90) & Dependency hygiene (deptry)
if ($pyFileCount -gt 0 -and (Get-Command vulture -ErrorAction SilentlyContinue)) {
    try {
        $vultOut = Join-Path $rawDir "vulture.txt"
        $vRaw = & vulture --min-confidence 90 --exclude ".venv,venv,node_modules,.git,dist,build,__pycache__" $repoPath 2>$null
        $vRaw | Out-File -FilePath $vultOut -Encoding utf8
        $vCount = 0
        foreach ($line in ($vRaw | Select-Object -First $TopN)) {
            if ($line -match '^(.+?):(\d+):\s+(.+?)\s+\((\d+)% confidence\)$') {
                $relF = $Matches[1].Replace($repoPath, "").TrimStart('\','/').Replace('\','/')
                Add-Finding -File $relF -Symbol "line:$($Matches[2])" -Kind "dead_code_candidate" -Score ([double]$Matches[4]) -Tool "vulture" -Confidence "$($Matches[4])%" -Evidence $Matches[3]
                $vCount++
            }
        }
        $toolStatus.Add("vulture (>=90%): $vCount top candidates")
    } catch {
        $toolStatus.Add("vulture: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("vulture: skipped")
}

$venvCandidate = $PythonVenv
if ([string]::IsNullOrWhiteSpace($venvCandidate) -and (Test-Path (Join-Path $repoPath ".venv"))) {
    $venvCandidate = (Join-Path $repoPath ".venv")
}
if ($pyFileCount -gt 0 -and -not [string]::IsNullOrWhiteSpace($venvCandidate) -and (Get-Command deptry -ErrorAction SilentlyContinue)) {
    try {
        $deptryOut = Join-Path $rawDir "deptry.json"
        $prevVenv = $env:VIRTUAL_ENV
        $env:VIRTUAL_ENV = $venvCandidate
        try {
            & deptry $repoPath -o $deptryOut 2>$null | Out-Null
        } finally {
            $env:VIRTUAL_ENV = $prevVenv
        }
        if (Test-Path $deptryOut) {
            $depIssues = Get-Content $deptryOut -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($di in ($depIssues | Select-Object -First $TopN)) {
                $code = [string]$di.error.code
                $msg = [string]$di.error.message
                $mod = [string]$di.module
                $locFile = if ($di.location.file) { [string]$di.location.file } else { "pyproject.toml" }
                Add-Finding -File $locFile -Symbol $mod -Kind "dependency_hygiene" -Score 65 -Tool "deptry" -Confidence "medium" -Evidence "$code $msg"
            }
        }
        $toolStatus.Add("deptry: ok (venv=$venvCandidate)")
    } catch {
        $toolStatus.Add("deptry: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("deptry: skipped (no target venv or non-Python)")
}

# 5. Copy-paste clones (jscpd) filtered to hotspot intersections
if (Get-Command jscpd -ErrorAction SilentlyContinue) {
    try {
        $jscpdDir = Join-Path $rawDir "jscpd"
        New-Item -ItemType Directory -Path $jscpdDir -Force | Out-Null
        & jscpd --reporters json --output $jscpdDir --min-lines 10 --min-tokens 70 --silent --ignore "**/node_modules/**,**/.git/**,**/.venv/**,**/venv/**,**/dist/**,**/build/**,**/target/**" $repoPath 2>$null | Out-Null
        $jscpdJson = Join-Path $jscpdDir "jscpd-report.json"
        if (Test-Path $jscpdJson) {
            $jData = Get-Content $jscpdJson -Raw -Encoding UTF8 | ConvertFrom-Json
            $dups = @($jData.duplicates)
            $hotspotDups = @($dups | Where-Object {
                $f1 = ([string]$_.firstFile.name).Replace('\','/')
                $f2 = ([string]$_.secondFile.name).Replace('\','/')
                $hotspotFiles.ContainsKey($f1) -or $hotspotFiles.ContainsKey($f2)
            })
            $picked = if ($hotspotDups.Count -gt 0) { $hotspotDups } else { $dups }
            foreach ($d in ($picked | Select-Object -First 15)) {
                $f1 = ([string]$d.firstFile.name).Replace('\','/')
                $f2 = ([string]$d.secondFile.name).Replace('\','/')
                $lines = [int]$d.lines
                $kindTag = if ($hotspotFiles.ContainsKey($f1) -or $hotspotFiles.ContainsKey($f2)) { "hotspot_clone" } else { "clone" }
                Add-Finding -File $f1 -Symbol "lines:$($d.firstFile.start)-$($d.firstFile.end)" -Kind $kindTag -Score ([double]$lines) -Tool "jscpd" -Confidence "medium" -Evidence "Duplicated $lines lines with $f2`:$($d.secondFile.start)-$($d.secondFile.end)"
            }
            $toolStatus.Add("jscpd: $($dups.Count) total clones ($($hotspotDups.Count) intersect hotspots)")
        } else {
            $toolStatus.Add("jscpd: no report generated")
        }
    } catch {
        $toolStatus.Add("jscpd: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("jscpd: skipped")
}

# 6. Secrets (gitleaks)
if (Get-Command gitleaks -ErrorAction SilentlyContinue) {
    try {
        $glOut = Join-Path $rawDir "gitleaks.json"
        $glArgs = @("detect", "--source", $repoPath, "--no-banner", "--report-format", "json", "--report-path", $glOut, "--exit-code", "0")
        if (-not (Test-Path (Join-Path $repoPath ".git"))) { $glArgs += "--no-git" }
        & gitleaks @glArgs 2>$null | Out-Null
        if (Test-Path $glOut) {
            $glRaw = Get-Content $glOut -Raw -Encoding UTF8
            if ($glRaw.Trim().StartsWith("[")) {
                $leaks = $glRaw | ConvertFrom-Json
                foreach ($lk in ($leaks | Select-Object -First $TopN)) {
                    Add-Finding -File ([string]$lk.File) -Symbol "line:$($lk.StartLine)" -Kind "secret_leak" -Score 100 -Tool "gitleaks" -Confidence "high" -Evidence "Rule=$($lk.RuleID); commit=$($lk.Commit)"
                }
                $toolStatus.Add("gitleaks: $($leaks.Count) findings")
            } else {
                $toolStatus.Add("gitleaks: 0 findings")
            }
        }
    } catch {
        $toolStatus.Add("gitleaks: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("gitleaks: skipped")
}

# 7. Supply chain CVE (osv-scanner)
$lockPatterns = @("package-lock.json","pnpm-lock.yaml","yarn.lock","uv.lock","poetry.lock","requirements.txt","Cargo.lock","go.sum")
$hasLock = $false
foreach ($lp in $lockPatterns) {
    if (Get-ChildItem -Path $repoPath -Filter $lp -Recurse -Depth 3 -ErrorAction SilentlyContinue) { $hasLock = $true; break }
}
if ($hasLock -and (Get-Command osv-scanner -ErrorAction SilentlyContinue)) {
    try {
        $osvOut = Join-Path $rawDir "osv.json"
        & osv-scanner scan --format json -r $repoPath 2>$null | Out-File -FilePath $osvOut -Encoding utf8
        if (Test-Path $osvOut) {
            $osvRaw = Get-Content $osvOut -Raw -Encoding UTF8
            if ($osvRaw.Trim().StartsWith("{")) {
                $osvData = $osvRaw | ConvertFrom-Json
                $vulnCount = 0
                foreach ($r in @($osvData.results)) {
                    $srcPath = ([string]$r.source.path).Replace($repoPath, "").TrimStart('\','/').Replace('\','/')
                    foreach ($pkg in @($r.packages)) {
                        foreach ($v in @($pkg.vulnerabilities)) {
                            $vulnCount++
                            if ($vulnCount -le $TopN) {
                                Add-Finding -File $srcPath -Symbol "$($pkg.package.name)@$($pkg.package.version)" -Kind "cve_vuln" -Score 85 -Tool "osv-scanner" -Confidence "high" -Evidence "$($v.id): $($v.summary)"
                            }
                        }
                    }
                }
                $toolStatus.Add("osv-scanner: $vulnCount vulnerabilities")
            } else {
                $toolStatus.Add("osv-scanner: ok (no JSON vulnerabilities)")
            }
        }
    } catch {
        $toolStatus.Add("osv-scanner: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("osv-scanner: skipped")
}

# 8. Python read-only lint check (ruff)
if ($pyFileCount -gt 0 -and (Get-Command ruff -ErrorAction SilentlyContinue)) {
    try {
        $ruffOut = Join-Path $rawDir "ruff.json"
        & ruff check --output-format json --no-fix --exit-zero $repoPath 2>$null | Out-File -FilePath $ruffOut -Encoding utf8
        if (Test-Path $ruffOut) {
            $ruffRaw = Get-Content $ruffOut -Raw -Encoding UTF8
            if ($ruffRaw.Trim().StartsWith("[")) {
                $ruffItems = @($ruffRaw | ConvertFrom-Json)
                foreach ($ri in ($ruffItems | Select-Object -First 10)) {
                    $rf = ([string]$ri.filename).Replace($repoPath, "").TrimStart('\','/').Replace('\','/')
                    $row = if ($ri.location.row) { $ri.location.row } else { 1 }
                    Add-Finding -File $rf -Symbol "line:$row" -Kind "lint_debt" -Score 40 -Tool "ruff" -Confidence "high" -Evidence "$($ri.code): $($ri.message)"
                }
                $toolStatus.Add("ruff (read-only): $($ruffItems.Count) issues")
            } else {
                $toolStatus.Add("ruff (read-only): 0 issues")
            }
        }
    } catch {
        $toolStatus.Add("ruff: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("ruff: skipped")
}

# 9. GitNexus index status check (read-only)
if (Get-Command gitnexus -ErrorAction SilentlyContinue) {
    try {
        $gnOut = Join-Path $rawDir "gitnexus-status.json"
        Push-Location $repoPath
        try {
            $gnRaw = & gitnexus status --json 2>&1
            $gnExit = $LASTEXITCODE
        } finally {
            Pop-Location
        }
        $gnRaw | Out-File -FilePath $gnOut -Encoding utf8
        $gnJsonLine = ($gnRaw | Where-Object { $_ -match '^\s*\{' }) | Select-Object -Last 1
        $needsAnalyze = ($gnExit -ne 0) -or (-not $gnJsonLine)
        if ($gnJsonLine) {
            try {
                $gnObj = $gnJsonLine | ConvertFrom-Json
                if ($gnObj.error -or ($gnObj.indexed -eq $false) -or ($gnObj.stale -eq $true) -or ($gnObj.status -and $gnObj.status -notin @("current", "up-to-date", "indexed", "ok"))) {
                    $needsAnalyze = $true
                }
            } catch {
                $needsAnalyze = $true
            }
        }
        if ($needsAnalyze) {
            $warnings.Add("ACTION_REQUIRED: GitNexus index missing or stale -> run 'gitnexus analyze --skip-agents-md' before spawning area recon workers!")
            $toolStatus.Add("gitnexus status: needs analyze")
        } else {
            $toolStatus.Add("gitnexus status: indexed")
        }
    } catch {
        $warnings.Add("ACTION_REQUIRED: GitNexus index missing or stale -> run 'gitnexus analyze --skip-agents-md' before spawning area recon workers!")
        $toolStatus.Add("gitnexus status: error ($($_.Exception.Message))")
    }
} else {
    $toolStatus.Add("gitnexus status: cli missing")
}

# 10. Detect repo stack markers & optional typechecks
$hasCargo = [bool](Get-ChildItem -Path $repoPath -Filter "Cargo.toml" -Recurse -Depth 3 -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\(target|node_modules|\.git)\\' } | Select-Object -First 1)
$hasTsConfig = [bool](Get-ChildItem -Path $repoPath -Filter "tsconfig.json" -Recurse -Depth 3 -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\(node_modules|dist|build|\.git)\\' } | Select-Object -First 1)
$hasPyProject = (Test-Path (Join-Path $repoPath "pyproject.toml")) -or (Test-Path (Join-Path $repoPath "requirements.txt")) -or ($pyFileCount -gt 0)
$hasGoMod = [bool](Get-ChildItem -Path $repoPath -Filter "go.mod" -Recurse -Depth 3 -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\(vendor|\.git)\\' } | Select-Object -First 1)

if ($RunTypeChecks) {
    if ($hasTsConfig -and (Get-Command npx -ErrorAction SilentlyContinue)) {
        $tscOut = Join-Path $rawDir "tsc.txt"
        Push-Location $repoPath
        try {
            & npx --no-install tsc --noEmit 2>&1 | Out-File -FilePath $tscOut -Encoding utf8
            $toolStatus.Add("tsc --noEmit: exit=$LASTEXITCODE (log -> $tscOut)")
        } finally { Pop-Location }
    }
    if ($hasCargo -and (Get-Command cargo -ErrorAction SilentlyContinue)) {
        $clippyOut = Join-Path $rawDir "clippy.txt"
        Push-Location $repoPath
        try {
            & cargo clippy --all-targets --message-format=short 2>&1 | Out-File -FilePath $clippyOut -Encoding utf8
            $toolStatus.Add("cargo clippy: exit=$LASTEXITCODE (log -> $clippyOut)")
        } finally { Pop-Location }
    }
}

# Write normalized findings.jsonl & summary.md
$findingsPath = Join-Path $OutDir "findings.jsonl"
$sortedFindings = $findings | Sort-Object -Property score -Descending
$jsonlLines = foreach ($f in $sortedFindings) { $f | ConvertTo-Json -Compress }
if ($jsonlLines) {
    $jsonlLines | Set-Content -Path $findingsPath -Encoding utf8
} else {
    "" | Set-Content -Path $findingsPath -Encoding utf8
}

$summaryPath = Join-Path $OutDir "summary.md"
$langLine = if ($languages.Count -gt 0) {
    ($languages.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 8 | ForEach-Object { "$($_.Key):$($_.Value)" }) -join ", "
} else {
    "JS/TS:$jsTsFileCount, Python:$pyFileCount"
}

$sum = New-Object System.Collections.Generic.List[string]
$sum.Add("# Tech-Debt Scan Summary ($repoName)")
$sum.Add("- Repo: ``$repoPath``")
$sum.Add("- Languages: $langLine")
$sum.Add("- Normalized findings: $($sortedFindings.Count) -> ``$findingsPath``")
$sum.Add("- Raw outputs (outside repo): ``$rawDir``")
$sum.Add("")
if ($warnings.Count -gt 0) {
    $sum.Add("## Warnings / Circuit Breakers")
    foreach ($w in $warnings) { $sum.Add("- **$w**") }
    $sum.Add("")
}
$sum.Add("## Tool Status")
foreach ($ts in $toolStatus) { $sum.Add("- $ts") }
$sum.Add("")
$sum.Add("## Baseline & Stack Checklist (Complete in Wave 0)")
$sum.Add("- Always: ``gitnexus analyze --skip-agents-md``, reproducible green build/test + flaky quarantine, native coverage capture")
if ($hasCargo) {
    $sum.Add("- Rust/Tauri detected (``Cargo.toml``): run ``cargo clippy --all-targets``, ``cargo test``, ``cargo llvm-cov``; keep Tauri IPC / ``Cargo.toml`` / ``Cargo.lock`` in Stage 2 serial or forbidden zone")
}
if ($hasTsConfig -or $hasPkgJson) {
    $sum.Add("- JS/TS detected: run ``npx tsc --noEmit`` and native coverage (``vitest --coverage`` / ``jest --coverage``)")
}
if ($hasPyProject) {
    $sum.Add("- Python detected: run ``pyright`` / ``basedpyright`` and ``pytest --cov``")
}
if ($hasGoMod) {
    $sum.Add("- Go detected (``go.mod``): run ``go vet ./...`` / ``golangci-lint run`` and ``go test -cover ./...``")
}
$sum.Add("")
$sum.Add("## Top Findings Preview (Top 15)")
$sum.Add("| Score | Kind | Tool | Confidence | File | Symbol | Evidence |")
$sum.Add("|---:|---|---|---|---|---|---|")
foreach ($item in ($sortedFindings | Select-Object -First 15)) {
    $ev = ($item.evidence -replace '\|', '/').Trim()
    if ($ev.Length -gt 75) { $ev = $ev.Substring(0, 72) + "..." }
    $sum.Add("| $($item.score) | $($item.kind) | $($item.tool) | $($item.confidence) | ``$($item.file)`` | ``$($item.symbol)`` | $ev |")
}
$sum | Set-Content -Path $summaryPath -Encoding utf8

Write-Output "DEBT_SCAN_OK"
Write-Output "SUMMARY=$summaryPath"
Write-Output "FINDINGS=$findingsPath"
Write-Output "RAW_DIR=$rawDir"
foreach ($w in $warnings) { Write-Output "WARN: $w" }
exit 0
