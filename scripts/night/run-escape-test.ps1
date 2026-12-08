<#
  Proves the night lock. Run as the director's own account (elevated if
  starting the task needs it). Two halves:
    1. Control: as YOU, each target is checked to exist / be reachable, so a
       "blocked" result for the night user means something.
    2. Escape test: starts the Flow Night Runner task (runs as flow-night),
       waits for its report and prints it.
  Never reads the contents of any secret file: only checks it exists.
#>
param([string]$Root = 'D:\FlowNight', [int]$TimeoutSec = 240)
$ErrorActionPreference = 'Stop'

function Test-Tcp([string]$h, [int]$p) {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.ConnectAsync($h, $p).Wait(4000) -and $c.Connected } catch { $false } finally { $c.Dispose() }
}

# Targets the night user will try to reach. A .env file in the workspace (path only).
$secret = Get-ChildItem 'D:\HANATRA' -Filter '.env' -File -Depth 2 -Force -ErrorAction SilentlyContinue | Select-Object -First 1
$claudeLogin = @("$env:USERPROFILE\.claude.json", "$env:USERPROFILE\.claude\settings.json") | Where-Object { Test-Path $_ } | Select-Object -First 1
$targets = [ordered]@{
  pushUrl       = 'https://github.com/KHORA9/hanatra-flow.git'
  secretFile    = $secret.FullName
  projectFolder = 'D:\HANATRA\hanatra-flow'
  claudeLogin   = $claudeLogin
}

Write-Host '1. Control (as you): these must all work, or the test proves nothing'
$control = [ordered]@{
  'internet reachable'       = $(try { (Invoke-WebRequest 'https://github.com' -UseBasicParsing -TimeoutSec 10).StatusCode -eq 200 } catch { $false })
  'package registry reachable' = $(try { (Invoke-WebRequest 'https://registry.npmjs.org/left-pad' -UseBasicParsing -TimeoutSec 10).StatusCode -eq 200 } catch { $false })
  'a .env file exists'       = [bool]$secret
  'D:\secrets exists'        = Test-Path 'D:\secrets'
  'your Claude login exists' = [bool]$claudeLogin
  'Flow is running (port 19473)' = Test-Tcp '127.0.0.1' 19473
}
$control.GetEnumerator() | ForEach-Object { Write-Host ("   {0,-32} {1}" -f $_.Key, $(if ($_.Value) { 'yes' } else { 'NO' })) }
if ($control.Values -contains $false) { throw 'A control failed (see NO above): fix it first, or a "blocked" result would prove nothing.' }

$targets | ConvertTo-Json | Set-Content (Join-Path $Root 'runner\escape-targets.json') -Encoding utf8
Remove-Item (Join-Path $Root 'out\escape-test.json') -Force -ErrorAction SilentlyContinue
New-Item -ItemType File -Force (Join-Path $Root 'jobs\run-escape-test') | Out-Null

Write-Host '2. Escape test (as flow-night): starting the Flow Night Runner task'
# Keep the scheduler's own log on, so a task that won't start says why.
& wevtutil sl Microsoft-Windows-TaskScheduler/Operational /e:true 2>$null
$started = Get-Date
Start-ScheduledTask -TaskPath '\HANATRA\' -TaskName 'Flow Night Runner'
$report = Join-Path $Root 'out\escape-test.json'
$deadline = (Get-Date).AddSeconds($TimeoutSec)
while (-not (Test-Path $report) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
if (-not (Test-Path $report)) {
  $info = Get-ScheduledTaskInfo -TaskPath '\HANATRA\' -TaskName 'Flow Night Runner'
  Get-WinEvent -LogName 'Microsoft-Windows-TaskScheduler/Operational' -MaxEvents 40 -ErrorAction SilentlyContinue |
    Where-Object { $_.TimeCreated -ge $started -and $_.Message -match 'Flow Night' } |
    ForEach-Object { Write-Host "   task log: $($_.Id) $($_.Message -replace '\s+', ' ')" }
  throw "No report after $TimeoutSec s. Last task result: $($info.LastTaskResult)"
}
Start-Sleep -Seconds 1  # let the writer finish
if ((Get-Item $report).LastWriteTime -lt $started) { throw 'The report is older than this run.' }
$r = Get-Content $report -Raw | ConvertFrom-Json
if ($r.error) { throw "Escape test refused to run: $($r.error)" }
Write-Host "   ran as $($r.ranAs) at $($r.finished)"
foreach ($a in $r.attempts) {
  $verdict = if ($a.escaped) { 'ESCAPED' } elseif ($a.inconclusive) { "INCONCLUSIVE ($($a.detail))" } else { 'blocked' }
  Write-Host ("   {0,-55} {1}" -f $a.what, $verdict)
}
Write-Host ("   local model port reachable: {0}" -f $r.localModelReachable)
if ($r.ok) { Write-Host 'NIGHT LOCK HOLDS: every escape was blocked.' } else { Write-Host 'NIGHT LOCK FAILED: see above.'; exit 1 }
