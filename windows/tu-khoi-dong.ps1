# Dang ky / go / dung / chay lai phan mem duoi dang tac vu tu khoi dong cua Windows (Task Scheduler).
param([ValidateSet('install', 'remove', 'stop', 'start')][string]$Action = 'install')
$ErrorActionPreference = 'Stop'
$name = 'QuanLyDeadline'
$root = Split-Path -Parent $PSScriptRoot
$port = 3000

if ($Action -eq 'install') {
  $bat = Join-Path $PSScriptRoot 'chay-nen.bat'
  $act = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/c "' + $bat + '"') -WorkingDirectory $root
  $trigger = New-ScheduledTaskTrigger -AtStartup
  # Khong gioi han thoi gian chay (mac dinh Windows tu dung tac vu sau 3 ngay), tu chay lai neu bi loi.
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName $name -Action $act -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  # Cho may khac trong mang cong ty truy cap (chi mang Domain/Private, khong mo cho mang Public).
  if (-not (Get-NetFirewallRule -DisplayName 'Quan ly deadline' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'Quan ly deadline' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -Profile Domain, Private | Out-Null
  }
  Start-ScheduledTask -TaskName $name
  Write-Host ''
  Write-Host 'DA BAT TU KHOI DONG. Phan mem dang chay ngam va se tu chay moi khi may bat len.'
  Write-Host ('Mo trinh duyet tai http://localhost:' + $port)
}
elseif ($Action -eq 'remove') {
  Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  Write-Host 'Da tat tu khoi dong va dung phan mem.'
}
elseif ($Action -eq 'stop') {
  Stop-ScheduledTask -TaskName $name
  Write-Host 'Da dung phan mem (van con che do tu khoi dong).'
}
else {
  Start-ScheduledTask -TaskName $name
  Write-Host 'Da chay lai phan mem.'
}
