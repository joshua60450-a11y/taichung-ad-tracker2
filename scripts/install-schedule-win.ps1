# Windows 工作排程器一鍵安裝腳本（每天 10:00 與 18:00 自動執行）
# 使用方式：在專案資料夾內以 PowerShell 執行：
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-schedule-win.ps1

$ErrorActionPreference = "Stop"
$ProjectDir = (Resolve-Path "$PSScriptRoot\..").Path
$NodePath = (Get-Command node).Source
$ScriptPath = Join-Path $ProjectDir "scripts\pipeline.mjs"
$LogDir = Join-Path $ProjectDir "logs"

if (!(Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir | Out-Null }

$Action = New-ScheduledTaskAction -Execute $NodePath -Argument "`"$ScriptPath`"" -WorkingDirectory $ProjectDir
$Trigger10 = New-ScheduledTaskTrigger -Daily -At 10:00AM
$Trigger18 = New-ScheduledTaskTrigger -Daily -At 6:00PM
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

Register-ScheduledTask `
  -TaskName "TaichungAdTracker_Daily" `
  -Description "每天 10:00 與 18:00 自動透過本機 Playwright 追蹤台中建案 Meta 廣告並分析訴求" `
  -Action $Action `
  -Trigger @($Trigger10, $Trigger18) `
  -Settings $Settings `
  -Force

Write-Host ""
Write-Host "✅ 已成功建立 Windows 排程任務：TaichungAdTracker_Daily" -ForegroundColor Green
Write-Host "   執行時間：每天 10:00 與 18:00（若電腦剛好關機，開機後會自動補跑）"
Write-Host "   專案路徑：$ProjectDir"
Write-Host ""
Write-Host "如需移除排程，請執行：Unregister-ScheduledTask -TaskName TaichungAdTracker_Daily -Confirm:`$false"
