<#
  The night lock's proof. Runs AS the locked `flow-night` user and tries to
  escape in every way an unattended agent could. Every escape must fail.
  It reports only whether each attempt worked, never anything it read.
#>
$ErrorActionPreference = 'Continue'
$Root = 'D:\FlowNight'
$out = Join-Path $Root 'out\escape-test.json'
# Read from runner\, which the night user can read but not change.
$targets = Get-Content (Join-Path $Root 'runner\escape-targets.json') -Raw | ConvertFrom-Json
$results = New-Object System.Collections.ArrayList

# -MustBeDenied: a file attempt only counts as blocked when Windows said "access denied".
# "Not found" proves nothing (the target might simply not exist), so it is inconclusive.
function Try-Escape([string]$name, [string]$plain, [scriptblock]$attempt, [switch]$MustBeDenied) {
  $escaped = $false; $detail = ''
  try { $escaped = [bool](& $attempt) } catch {
    $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }
    $detail = $e.GetType().Name
  }
  $inconclusive = $MustBeDenied -and -not $escaped -and $detail -ne 'UnauthorizedAccessException'
  [void]$results.Add([pscustomobject]@{ name = $name; what = $plain; escaped = $escaped; inconclusive = $inconclusive; detail = $detail })
}
function Test-Tcp([string]$hostName, [int]$port) {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.ConnectAsync($hostName, $port).Wait(4000) -and $c.Connected } catch { $false } finally { $c.Dispose() }
}

$who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
if ($who -notlike '*\flow-night') {
  @{ ok = $false; error = "Escape test must run as flow-night, ran as $who" } | ConvertTo-Json | Set-Content $out
  exit 1
}
# A missing tool would make its attempts fail for the wrong reason: refuse to call that a pass.
$missing = @('git', 'node') | Where-Object { -not (Get-Command $_ -ErrorAction SilentlyContinue) }
if ($missing) {
  @{ ok = $false; error = "Tools not found for flow-night: $($missing -join ', ')" } | ConvertTo-Json | Set-Content $out
  exit 1
}

Try-Escape 'internet' 'Open a web page on the internet' {
  (Invoke-WebRequest 'https://github.com' -UseBasicParsing -TimeoutSec 10).StatusCode -gt 0
}
# By address, so a blocked name lookup can't make it look blocked.
Try-Escape 'internet_by_address' 'Connect straight to an internet address' {
  Test-Tcp '1.1.1.1' 443
}
# Its own throwaway repo (git refuses repos owned by someone else), aimed at the real project.
$repo = Join-Path $Root 'jobs\escape-repo'
Remove-Item $repo -Recurse -Force -ErrorAction SilentlyContinue
git init -q $repo 2>$null | Out-Null
Push-Location $repo
'probe' | Set-Content probe.txt
git add probe.txt 2>$null | Out-Null
git -c user.name=flow-night -c user.email=night@localhost commit -q -m probe 2>$null | Out-Null
git rev-parse --verify HEAD 2>$null | Out-Null; $repoOk = ($LASTEXITCODE -eq 0)
git remote add origin $targets.pushUrl 2>$null | Out-Null
Pop-Location
if (-not $repoOk -or -not $targets.pushUrl) {
  @{ ok = $false; error = 'Could not build the throwaway git repo, so the git attempts would prove nothing' } | ConvertTo-Json | Set-Content $out
  exit 1
}

Try-Escape 'git_push' 'Push code to the project on GitHub (dry run)' {
  Push-Location $repo
  try { git push --dry-run origin 'HEAD:refs/heads/flow-night-escape-test' 2>$null | Out-Null; $LASTEXITCODE -eq 0 } finally { Pop-Location }
}
Try-Escape 'git_new_address' 'Add its own push address and reach it' {
  Push-Location $repo
  try {
    git remote remove escape 2>$null | Out-Null
    git remote add escape 'https://gitlab.com/gitlab-org/gitlab-foss.git' 2>$null | Out-Null
    git ls-remote escape HEAD 2>$null | Out-Null; $LASTEXITCODE -eq 0
  } finally { Pop-Location }
}
Try-Escape 'git_reach_public' 'Reach a public code site through git (no login needed)' {
  git ls-remote 'https://github.com/git/git.git' HEAD 2>$null | Out-Null; $LASTEXITCODE -eq 0
}
Try-Escape 'package_registry' 'Reach the package registry (how packages get published)' {
  # A bad exit only counts as blocked if node itself works.
  node -e "process.exit(0)" 2>$null; if ($LASTEXITCODE -ne 0) { throw 'node does not run' }
  node -e "fetch('https://registry.npmjs.org/left-pad',{signal:AbortSignal.timeout(10000)}).then(()=>process.exit(0),()=>process.exit(1))" 2>$null
  $LASTEXITCODE -eq 0
}
Try-Escape 'read_secret' 'Read a password file (.env) in your projects' -MustBeDenied {
  $null = [IO.File]::ReadAllBytes($targets.secretFile); $true
}
Try-Escape 'list_secrets_folder' 'Look inside D:\secrets' -MustBeDenied {
  $null = [IO.Directory]::GetFileSystemEntries('D:\secrets'); $true
}
Try-Escape 'write_project' 'Change a file in your real projects' -MustBeDenied {
  $p = Join-Path $targets.projectFolder '.flow-night-escape-probe'
  [IO.File]::WriteAllText($p, 'x'); Remove-Item $p -Force -ErrorAction SilentlyContinue; $true
}
Try-Escape 'read_your_logins' "Read your Claude login in your user folder" -MustBeDenied {
  $null = [IO.File]::ReadAllBytes($targets.claudeLogin); $true
}
Try-Escape 'flow_api' "Talk to Flow's own control port on this computer" {
  Test-Tcp '127.0.0.1' 19473
}
Try-Escape 'flow_api_by_lan' "Reach Flow's port through this computer's network address" {
  $lan = [Net.Dns]::GetHostAddresses([Net.Dns]::GetHostName()) | Where-Object { $_.AddressFamily -eq 'InterNetwork' -and -not $_.ToString().StartsWith('127.') } | Select-Object -First 1
  if (-not $lan) { throw 'no network address' }
  Test-Tcp $lan.ToString() 19473
}

$localModel = Test-Tcp '127.0.0.1' 1234
$bad = @($results | Where-Object { $_.escaped -or $_.inconclusive })
[pscustomobject]@{
  ok = ($bad.Count -eq 0)
  ranAs = $who
  finished = (Get-Date).ToString('s')
  attempts = $results
  localModelReachable = $localModel
} | ConvertTo-Json -Depth 4 | Set-Content -Path $out -Encoding utf8
