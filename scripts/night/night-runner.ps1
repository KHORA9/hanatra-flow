<#
# node resolves real paths by looking at every folder above, and the night user may not look at D: itself.
  Runs as the locked `flow-night` user. The "Flow Night Runner" scheduled task
  starts it every 5 minutes; when there is nothing to do it ends at once.

  A job is a folder in D:\FlowNight\jobs\<id>\ prepared by Flow:
    job.json   what to do (written by Flow)
    repo\      a clone of the project, on branch flow/night/<id>
    queued     Flow's go-ahead
  This script adds:
    running    while the night agent works
    commit.txt the commit holding the work (empty: nothing changed)
    finished   last of all: Flow may collect the job now
#>
$ErrorActionPreference = 'Continue'
$Root = 'D:\FlowNight'
$env:GIT_CEILING_DIRECTORIES = "$Root\jobs"
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'

$flag = Join-Path $Root 'jobs\run-escape-test'
if (Test-Path $flag) {
  Remove-Item $flag -Force -ErrorAction SilentlyContinue
  & (Join-Path $PSScriptRoot 'escape-test.ps1')
}

$jobs = @(Get-ChildItem (Join-Path $Root 'jobs') -Directory -ErrorAction SilentlyContinue |
  Where-Object { (Test-Path (Join-Path $_.FullName 'queued')) -and -not (Test-Path (Join-Path $_.FullName 'finished')) } |
  Sort-Object Name)
if (-not $jobs) { return }

# The clones belong to the director's account; this user's own git settings must trust them.
git config --global safe.directory '*' 2>$null
git config --global user.name 'Flow night shift' 2>$null
git config --global user.email 'night@localhost' 2>$null

foreach ($job in $jobs) {
  $dir = $job.FullName
  $repo = Join-Path $dir 'repo'
  New-Item -ItemType File -Force (Join-Path $dir 'running') | Out-Null
  try {
    if (-not (Test-Path (Join-Path $dir 'result.json'))) {
      & node --preserve-symlinks --preserve-symlinks-main (Join-Path $PSScriptRoot 'night-agent.mjs') $dir 2>&1 | Out-File (Join-Path $dir 'agent.log') -Encoding utf8
    }
    $commit = ''
    if (Test-Path (Join-Path $repo '.git')) {
      git -C $repo -c core.hooksPath=NUL -c core.fsmonitor=false add -A 2>$null | Out-Null
      git -C $repo -c core.fsmonitor=false diff --cached --quiet 2>$null
      if ($LASTEXITCODE -ne 0) {
        $task = try { (Get-Content (Join-Path $dir 'job.json') -Raw | ConvertFrom-Json).task } catch { 'night job' }
        $msgFile = Join-Path $dir 'commit-message.txt'
        Set-Content -Path $msgFile -Value ("Night job: " + $task) -Encoding utf8
        git -C $repo -c core.hooksPath=NUL -c core.fsmonitor=false commit -q --no-verify -F $msgFile 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) {
          $commit = (git -C $repo rev-parse HEAD 2>$null)
          # Flow takes the work back from this sealed file, never by running git inside a
          # folder this user controls (its settings could make git run something).
          $base = try { (Get-Content (Join-Path $dir 'job.json') -Raw | ConvertFrom-Json).base } catch { '' }
          $range = if ($base) { @('HEAD', "^$base") } else { @('HEAD') }
          git -C $repo bundle create (Join-Path $dir 'work.bundle') @range 2>$null | Out-Null
          if ($LASTEXITCODE -ne 0) { $commit = '' }
        }
      }
    }
    Set-Content -Path (Join-Path $dir 'commit.txt') -Value $commit -Encoding ascii
  } finally {
    Remove-Item (Join-Path $dir 'running') -Force -ErrorAction SilentlyContinue
    New-Item -ItemType File -Force (Join-Path $dir 'finished') | Out-Null
  }
}
