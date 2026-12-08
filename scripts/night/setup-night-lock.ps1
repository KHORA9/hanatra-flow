#Requires -RunAsAdministrator
<#
  Night lock, Phase 0 of docs/NIGHT-SHIFT-PLAN.md.

  Creates the walled-off Windows user that unattended night jobs run as:
    - user `flow-night`: a standard user, hidden from the sign-in screen, no
      git / GitHub / npm / Claude logins, random password nobody ever sees
    - firewall: that user reaches NO internet, and on this computer only the
      local model ports (LM Studio 1234, Ollama 11434)
    - files: that user is denied everything on D:\ except D:\FlowNight, its
      own work area; Windows already keeps it out of C:\Users\shaah
    - a scheduled task, "Flow Night Runner", that runs
      D:\FlowNight\runner\night-runner.ps1 as that user, on demand only

  Run once, elevated. Safe to re-run. Undo with undo-night-lock.ps1.
  The D:\ permission change walks every file on D:, so it can take a while.
#>
param(
  [string]$User = 'flow-night',
  [string]$Root = 'D:\FlowNight',
  [string]$Drive = 'D:\',
  [int[]]$LocalModelPorts = @(1234, 11434),
  # Re-runs after a finished setup: skip the slow whole-drive step (already applied).
  [switch]$SkipDrive
)
$ErrorActionPreference = 'Stop'
$log = Join-Path $env:TEMP 'flow-night-setup.log'
function Say($m) { $line = "$(Get-Date -Format s)  $m"; Write-Host $line; Add-Content -Path $log -Value $line }

Say "Night lock setup starting (log: $log)"

# The lock is only as good as the firewall: refuse to set it up with the firewall off.
$off = @(Get-NetFirewallProfile | Where-Object { -not $_.Enabled } | ForEach-Object Name)
if ($off) { throw "Windows Firewall is off for: $($off -join ', '). Turn it on first." }

# 1. The user. The password is random, used once to register the task, then dropped.
$chars = [char[]]'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!#%+=?'
$bytes = New-Object byte[] 40
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$plain = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
$secure = ConvertTo-SecureString $plain -AsPlainText -Force

$existing = Get-LocalUser -Name $User -ErrorAction SilentlyContinue
if ($existing) {
  Set-LocalUser -Name $User -Password $secure -PasswordNeverExpires $true
  Say "User $User existed: password rotated"
} else {
  New-LocalUser -Name $User -Password $secure -PasswordNeverExpires -UserMayNotChangePassword `
    -AccountNeverExpires -Description 'HANATRA Flow night jobs (locked)' | Out-Null
  Say "User $User created"
}
# Only the plain Users group; never an administrator.
$usersGroup = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value.Split('\')[-1]
$adminsGroup = (New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544').Translate([Security.Principal.NTAccount]).Value.Split('\')[-1]
try { Add-LocalGroupMember -Group $usersGroup -Member $User -ErrorAction Stop } catch { if ($_.FullyQualifiedErrorId -notmatch 'MemberExists') { throw } }
# Checked by asking Windows directly (group listings can throw on stale entries).
$adminMembers = & net.exe localgroup $adminsGroup 2>$null
if ($adminMembers -contains $User) { throw "$User is an administrator. Refusing to continue." }
$sid = (Get-LocalUser -Name $User).SID.Value
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (-not $sid -or $sid -eq $me -or -not $sid.StartsWith('S-1-5-21-')) { throw "Unexpected SID '$sid' for $User. Refusing to continue." }
Say "User SID $sid"

# Hidden from the sign-in screen.
$hide = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'
New-Item -Path $hide -Force | Out-Null
New-ItemProperty -Path $hide -Name $User -Value 0 -PropertyType DWord -Force | Out-Null

# 2. Firewall: no internet at all; on this computer only the local model ports.
$principal = "O:LSD:(A;;CC;;;$sid)"
Get-NetFirewallRule -DisplayName 'flow_night_*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'flow_night_block_internet' -Direction Outbound -Action Block -LocalUser $principal `
  -RemoteAddress @('0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255', '::', '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff') -ErrorAction Stop | Out-Null
# Loopback: block every port except the local model ones (Windows applies block before allow,
# so the allowed ports are carved out of the block instead).
$ports = @(); $from = 1
foreach ($p in ($LocalModelPorts | Sort-Object)) { if ($p -gt $from) { $ports += "$from-$($p - 1)" }; $from = $p + 1 }
if ($from -le 65535) { $ports += "$from-65535" }
foreach ($proto in 'TCP', 'UDP') {
  $rp = if ($proto -eq 'TCP') { $ports } else { @('1-65535') }
  New-NetFirewallRule -DisplayName "flow_night_block_loopback_$($proto.ToLower())" -Direction Outbound -Action Block `
    -LocalUser $principal -Protocol $proto -RemoteAddress @('127.0.0.0/8', '::/127') -RemotePort $rp -ErrorAction Stop | Out-Null
}
Say "Firewall rules set (local model ports open: $($LocalModelPorts -join ', '))"
# Firewall rules don't cover traffic inside this computer; these filters do (only for the night user).
& (Join-Path $PSScriptRoot 'night-loopback.ps1') -User $User -AllowedPorts $LocalModelPorts
Say "Loopback filters set"


# 3. Its own work area, with explicit entries only (no inherited deny reaches it).
foreach ($d in $Root, "$Root\jobs", "$Root\out", "$Root\runner") { New-Item -ItemType Directory -Force -Path $d | Out-Null }
# Folder entries only: folder-inheritance flags applied to files with /T once left those files
# with an empty, unreadable ACL. Everything inside the folders then simply inherits.
& icacls $Root /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*${me}:(OI)(CI)F" "*${sid}:(OI)(CI)M" /C /Q | Out-Null
# The runner script is the director's, not the night user's: it may read and run it, never change it.
& icacls "$Root\runner" /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*${me}:(OI)(CI)F" "*${sid}:(OI)(CI)RX" /C /Q | Out-Null
foreach ($d in "$Root\jobs", "$Root\out") { & icacls $d /reset /C /Q | Out-Null }
foreach ($d in "$Root\jobs", "$Root\out", "$Root\runner") {
  if (Get-ChildItem $d -Force -ErrorAction SilentlyContinue) { & icacls "$d\*" /reset /T /C /Q | Out-Null }
}
$rules = @(Get-NetFirewallRule -DisplayName 'flow_night_*').Count
if ($rules -ne 3) { throw "Expected 3 night firewall rules, found $rules" }
foreach ($f in 'night-runner.ps1', 'escape-test.ps1', 'night-agent.mjs') { Copy-Item -Force (Join-Path $PSScriptRoot $f) "$Root\runner\$f" }
# Undo needs the SID even if the user is already gone.
Set-Content -Path "$Root\runner\night-user.sid" -Value $sid
Say "Work area ready at $Root"

# 4. Deny the night user everything else on the drive. Walks every file: slow, once.
if ($SkipDrive) { Say 'Skipping the drive step (-SkipDrive)' } else {
Say "Denying $User on $Drive (this walks the whole drive; please wait)"
& icacls $Drive /deny "*${sid}:(OI)(CI)F" /C /Q 2>&1 | Select-Object -Last 3 | ForEach-Object { Say "  icacls: $_" }
Say "Drive deny applied"

# An inherited deny loses to an explicit allow on a folder further down, and folders that
# don't inherit never got it. Find those folders and give each its own explicit deny
# (explicit deny beats everything). Recorded so undo can take them off again.
$broad = 'S-1-1-0', 'S-1-5-11', 'S-1-5-32-545', 'S-1-5-4', $sid
$patched = New-Object System.Collections.Generic.List[string]
$stack = New-Object System.Collections.Generic.Stack[string]
[IO.Directory]::GetDirectories($Drive) | Where-Object { $_ -ne $Root } | ForEach-Object { $stack.Push($_) }
$seen = 0
while ($stack.Count) {
  $dir = $stack.Pop(); $seen++
  try {
    $info = New-Object IO.DirectoryInfo $dir
    if ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    $acl = $info.GetAccessControl()
    $explicitAllow = $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) |
      Where-Object { $_.AccessControlType -eq 'Allow' -and $broad -contains $_.IdentityReference.Value }
    if ($acl.AreAccessRulesProtected -or $explicitAllow) {
      & icacls $dir /deny "*${sid}:(OI)(CI)F" /C /Q | Out-Null
      $patched.Add($dir)
    }
    foreach ($child in [IO.Directory]::GetDirectories($dir)) { $stack.Push($child) }
  } catch { }  # unreadable even to admins (system folders): the night user can't read it either
}
Set-Content -Path "$Root\runner\explicit-denies.txt" -Value $patched
Say "Checked $seen folders; added an explicit deny on $($patched.Count) that would otherwise let the night user in"
}

# 5. The on-demand task that runs night work as that user.
# A task that runs with a stored password logs on "as a batch job"; a plain user lacks that right.
function Set-BatchRight([string]$Sid, [switch]$Remove) {
  $tmp = Join-Path $env:TEMP "flow-night-rights-$PID"
  & secedit /export /cfg "$tmp.inf" /areas USER_RIGHTS /quiet | Out-Null
  $lines = Get-Content "$tmp.inf" -ErrorAction SilentlyContinue
  # Without a good export, writing the right back would strip it from every account: stop.
  if (-not ($lines -match '^\[Privilege Rights\]')) { throw 'Could not read the current user rights; left unchanged.' }
  $i = [array]::FindIndex($lines, [Predicate[string]] { param($l) $l -match '^SeBatchLogonRight\s*=' })
  $entries = if ($i -ge 0) { @(($lines[$i] -split '=', 2)[1].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) } else { @() }
  $entries = @($entries | Where-Object { $_ -ne "*$Sid" })
  if (-not $Remove) { $entries += "*$Sid" }
  @('[Unicode]', 'Unicode=yes', '[Version]', 'signature="$CHICAGO$"', 'Revision=1', '[Privilege Rights]',
    "SeBatchLogonRight = $($entries -join ',')") | Set-Content "$tmp.new.inf" -Encoding Unicode
  & secedit /configure /db "$tmp.sdb" /cfg "$tmp.new.inf" /areas USER_RIGHTS /quiet | Out-Null
  Remove-Item "$tmp.inf", "$tmp.new.inf", "$tmp.sdb", "$tmp.jfm" -Force -ErrorAction SilentlyContinue
}
Set-BatchRight -Sid $sid
Say "Granted $User the right to run as a scheduled job"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Root\runner\night-runner.ps1`"" -WorkingDirectory "$Root\jobs"
# Every 5 minutes, day and night: the runner ends at once when Flow has queued nothing.
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 8) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Flow Night Runner' -TaskPath '\HANATRA\' -Action $action -Trigger $trigger -Settings $settings `
  -User $User -Password $plain -RunLevel Limited -Force | Out-Null
$plain = $null; $secure = $null
Say "Scheduled task \HANATRA\Flow Night Runner registered (checks for queued night jobs every 5 minutes)"
Say "Night lock setup finished"
