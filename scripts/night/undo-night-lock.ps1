#Requires -RunAsAdministrator
<#
  Removes the night lock completely: scheduled task, firewall rules, the D:\
  deny entry, the hidden-user setting and the `flow-night` user.
  D:\FlowNight is kept unless -RemoveWorkArea is given (it may hold night work).
#>
param([string]$User = 'flow-night', [string]$Root = 'D:\FlowNight', [string]$Drive = 'D:\', [switch]$RemoveWorkArea)
$ErrorActionPreference = 'Continue'

Unregister-ScheduledTask -TaskPath '\HANATRA\' -TaskName 'Flow Night Runner' -Confirm:$false -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName 'flow_night_*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
try { & (Join-Path $PSScriptRoot 'night-loopback.ps1') -Remove } catch { Write-Warning "Loopback filters: $($_.Exception.Message)" }
$u = Get-LocalUser -Name $User -ErrorAction SilentlyContinue
$sid = if ($u) { $u.SID.Value } elseif (Test-Path "$Root\runner\night-user.sid") { (Get-Content "$Root\runner\night-user.sid" -Raw).Trim() }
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
if ($sid) {
  try { Set-BatchRight -Sid $sid -Remove } catch { Write-Warning $_.Exception.Message }
  if (Test-Path "$Root\runner\explicit-denies.txt") {
    Get-Content "$Root\runner\explicit-denies.txt" | Where-Object { $_ } | ForEach-Object { & icacls $_ /remove:d "*$sid" /C /Q | Out-Null }
  }
  Write-Host "Removing the deny entry from $Drive (walks the drive; please wait)"
  & icacls $Drive /remove:d "*$sid" /C /Q | Select-Object -Last 2
  Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid } | Remove-CimInstance -ErrorAction SilentlyContinue
}
if ($u) { Remove-LocalUser -Name $User }
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList' -Name $User -ErrorAction SilentlyContinue
if ($RemoveWorkArea) { Remove-Item $Root -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host 'Night lock removed.'
