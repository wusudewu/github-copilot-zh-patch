#Requires -Version 5.1
<#
.SYNOPSIS
    卸载 GitHub Copilot 界面汉化补丁。
.DESCRIPTION
    停止注入器、删除计划任务、移除 WebView2 调试策略。界面恢复英文，回答中文的指令补丁不受影响。
.EXAMPLE
    .\uninstall-ui.ps1
.NOTES
    作者：wusudewu
#>
[CmdletBinding()]
param(
    [switch]$CleanMisses
)

$ErrorActionPreference = "Stop"
$taskName = "CopilotZhPatch"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    throw "需要管理员权限：请右键 PowerShell 选择「以管理员身份运行」，再执行本脚本。"
}

# 只认本补丁这一份注入器：按名字 inject.mjs 全局匹配会误杀别的项目同名脚本
$injectorPath = [System.IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "patch-ui\inject.mjs"))

# 先抓注入器快照：下面停任务会连带杀掉它的子进程，之后再抓就永远是 0
$running = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like ("*" + $injectorPath + "*") })

# 命令行不含完整路径的实例（在 patch-ui 目录手工 node inject.mjs）杀不掉，但要如实报出来：
# 它仍在给当前会话注入，卸载后不重启 Copilot 界面不会回英文。
$manual = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*inject.mjs*" -and $_.ProcessId -notin $running.ProcessId })

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "已删除计划任务 $taskName" -ForegroundColor Green
}

$running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500
if ($manual.Count -gt 0) {
    Write-Host "已停止计划任务启动的注入器，但还有 $($manual.Count) 个不是它启动的（PID $($manual.ProcessId -join ', ')），没有强行结束" -ForegroundColor Yellow
    Write-Host "  它们仍在给当前会话注入中文：要立刻断干净请结束这些进程，或重启 Copilot" -ForegroundColor Yellow
} else {
    Write-Host "已停止注入器" -ForegroundColor Green
}

# 卸载也是强杀，同样补一条停止记录：下次谁看日志都能分清「卸载停的」还是「崩溃死的」
$stateFile = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "patch-ui\inject.state.json"
if ($running.Count -gt 0 -and (Test-Path $stateFile)) {
    try {
        $prevState = Get-Content $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($prevState.stoppedAt) {
            # 进程已经自己留下过真实停止记录（比如信号路径），别再覆盖成 uninstall
            Write-Host "保留进程自身的停止记录（原因 $($prevState.reason)）" -ForegroundColor DarkGray
        } else {
        $stamp = [ordered]@{
            pid       = $prevState.pid
            startedAt = $prevState.startedAt
            updatedAt = (Get-Date).ToString("o")
            pages     = $prevState.pages
            stoppedAt = (Get-Date).ToString("o")
            reason    = "uninstall"
        }
        [System.IO.File]::WriteAllText($stateFile, ($stamp | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
        }
    } catch {
        # 状态文件读不了就不写，不影响卸载
    }
}

$policyKey = "HKLM\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
$policyPath = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
$hasPolicy = $null -ne (Get-ItemProperty -Path $policyPath -Name "github.exe" -ErrorAction SilentlyContinue)
if ($hasPolicy) {
    reg delete $policyKey /v github.exe /f | Out-Null
    Write-Host "已移除 WebView2 调试策略" -ForegroundColor Green
} else {
    Write-Host "WebView2 调试策略本来就不存在，跳过" -ForegroundColor Yellow
}

$misses = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "patch-ui\misses.json"
if ($CleanMisses) {
    if (Test-Path $misses) {
        $backup = "$misses.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
        Copy-Item $misses $backup -Force
        Remove-Item -Force $misses
        Write-Host "已清理漏译记录（原文件备份为 $(Split-Path -Leaf $backup)）" -ForegroundColor Green
        Get-ChildItem "$misses.bak-*" -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -Skip 5 |
            Remove-Item -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path "$misses.broken") {
        Remove-Item -Force "$misses.broken"
        Write-Host "已删除损坏备份 misses.json.broken" -ForegroundColor Green
    }
} elseif (Test-Path $misses) {
    Write-Host "漏译记录保留在 patch-ui\misses.json；如需一并删除请加 -CleanMisses（会先备份）" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "重启 GitHub Copilot 后界面恢复英文。" -ForegroundColor Cyan
