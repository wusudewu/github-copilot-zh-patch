#Requires -Version 5.1
<#
.SYNOPSIS
    给 GitHub Copilot 桌面端装界面汉化补丁（同时保留回答中文的指令补丁）。
.DESCRIPTION
    1. 写入 WebView2 策略，让桌面端开放本机调试端口（仅 127.0.0.1）。
    2. 注册登录时启动的计划任务，用注入器把中文词表持续注入界面。
    3. 立即启动注入器，并写入用户级中文指令。
    需要管理员权限（WebView2 策略位于 HKLM）。
.EXAMPLE
    .\install-ui.ps1
.NOTES
    作者：wusudewu
#>
[CmdletBinding()]
param(
    [ValidateSet("simplified", "traditional")]
    [string]$Language
)

$existingInstructions = Join-Path $env:USERPROFILE ".copilot\copilot-instructions.md"
if (-not $Language -and (Test-Path $existingInstructions)) {
    $existingContent = Get-Content $existingInstructions -Raw -Encoding UTF8
    if ($existingContent -like "*繁體*") { $Language = "traditional" }
}
if (-not $Language) { $Language = "simplified" }

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$taskName = "CopilotZhPatch"
$injector = Join-Path $root "patch-ui\inject.mjs"
# 只认本补丁这一份注入器：按名字 inject.mjs 全局匹配会误杀别的项目同名脚本
$injectorPath = [System.IO.Path]::GetFullPath($injector)

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    throw "需要管理员权限：请右键 PowerShell 选择「以管理员身份运行」，再执行本脚本。"
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw "需要 Node.js 来运行界面注入器，请先安装 Node.js。"
}
# 用绝对路径注册任务：计划任务在登录上下文里跑，PATH 未必包含 nvm/fnm 这类用户级 Node
$nodeExe = $nodeCmd.Source
Write-Host "使用 Node：$nodeExe" -ForegroundColor DarkGray

# 注入器用到全局 WebSocket（Node 22 起提供）；计划任务直接吃 PATH 里的 node，版本不对会静默失败
$nodeVersion = & $nodeExe -p "process.versions.node"
$nodeMajor = [int](($nodeVersion -split "[.]")[0])
if ($nodeMajor -lt 22) {
    throw "Node 版本过低（$nodeVersion）：补丁需要 Node 22 或更高版本，请升级后重跑本脚本。"
}

$policyKey = "HKLM\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
reg add $policyKey /v github.exe /t REG_SZ /d "--remote-debugging-port=0 --remote-allow-origins=http://127.0.0.1:1" /f | Out-Null
Write-Host "已写入 WebView2 调试策略（随机端口 + 限制来源，仅 127.0.0.1）" -ForegroundColor Green

& (Join-Path $root "install.ps1") -Language $Language

$action = New-ScheduledTaskAction -Execute $nodeExe -Argument "`"$injector`"" -WorkingDirectory (Join-Path $root "patch-ui")
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(1)) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

# 先确保旧注入器退出，避免两个实例并发写状态文件
$wasRunning = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like ("*" + $injectorPath + "*") })
$wasRunning | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# 等到旧实例真的退出，再清掉它留下的陈旧锁，避免新实例撞上「已在运行」
$deadline = (Get-Date).AddSeconds(8)
do {
    Start-Sleep -Milliseconds 300
    $alive = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like ("*" + $injectorPath + "*") })
} while ($alive.Count -gt 0 -and (Get-Date) -lt $deadline)
# 探活不能只看完整路径：在 patch-ui 目录手工 node inject.mjs 起的实例命令行不含完整路径，
# 既杀不掉也看不见。只要还有任何 inject.mjs 实例在跑就保留锁——删锁会让两个实例并存写 misses.json。
$stillAny = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*inject.mjs*" })
if ($stillAny.Count -gt 0) {
    Write-Host "警告：仍有 $($stillAny.Count) 个注入器在跑（PID $($stillAny.ProcessId -join ', ')），可能是命令行不含完整路径的手工实例。保留 inject.lock，新实例会自行退让（日志写「another injector instance is already running」）" -ForegroundColor Yellow
} else {
    Remove-Item (Join-Path $root "patch-ui\inject.lock") -Force -ErrorAction SilentlyContinue
}
# 强杀不会留下停止记录；这里不删文件，而是补一条「安装接管」的停止记录，
# 既避免下次启动误报「疑似崩溃」，也不丢掉上一实例的 PID 和时间用于追溯
# 只在「我们确实杀掉了一个正在运行的实例」且「它真的退出了」时才标注接管：
# 若安装前根本没在跑（上一实例可能早已崩溃），保留原记录，别把死因改写成安装接管；
# 若 8 秒后仍未退出，新实例会自行退让，此时写停止记录反而会被旧实例心跳覆盖。
$stateFile = Join-Path $root "patch-ui\inject.state.json"
if ($wasRunning.Count -eq 0) {
    Write-Host "安装前没有运行中的注入器，保留原有状态记录" -ForegroundColor DarkGray
} elseif ($stillAny.Count -gt 0) {
    Write-Host "旧实例未在 8 秒内退出，跳过接管记录以免与它的心跳冲突" -ForegroundColor Yellow
} elseif (Test-Path $stateFile) {
    try {
        $prevState = Get-Content $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $stamp = [ordered]@{
            pid       = $prevState.pid
            startedAt = $prevState.startedAt
            updatedAt = (Get-Date).ToString("o")
            pages     = $prevState.pages
            stoppedAt = (Get-Date).ToString("o")
            reason    = "install-takeover"
        }
        $json = $stamp | ConvertTo-Json
        [System.IO.File]::WriteAllText($stateFile, $json, (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        Remove-Item $stateFile -Force -ErrorAction SilentlyContinue
    }
}

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "已注册计划任务 $taskName（登录自动启动注入器）" -ForegroundColor Green

# 任务是 IgnoreNew：旧实例没退干净时这次启动会被静默忽略，那汉化就要等到下次登录，所以确认一下
Start-Sleep -Seconds 3
$started = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like ("*" + $injectorPath + "*") })
if ($started.Count -eq 0 -and $stillAny.Count -gt 0) {
    # 有别的实例持锁：新实例按设计退让，汉化并没有断，别在这里报故障
    Write-Host "新实例已按锁退让，汉化仍由已在运行的注入器（PID $($stillAny.ProcessId -join ', ')）负责；下次登录由计划任务接管" -ForegroundColor DarkGray
} elseif ($started.Count -eq 0) {
    Write-Host "计划任务没有拉起注入器，改为直接启动" -ForegroundColor Yellow
    Start-Process -FilePath $nodeExe -ArgumentList ('"' + $injector + '"') -WorkingDirectory (Join-Path $root "patch-ui") -WindowStyle Hidden
    Start-Sleep -Seconds 2
    $started = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like ("*" + $injectorPath + "*") })
    if ($started.Count -gt 0) {
        Write-Host "已直接启动注入器（PID $($started[0].ProcessId)），下次登录起由计划任务接管" -ForegroundColor Green
    } else {
        Write-Host "注入器仍未启动，运行 查看状态.cmd 看日志" -ForegroundColor Yellow
    }
}
Write-Host ""
Write-Host "最后一步：完全退出并重新打开 GitHub Copilot（托盘图标 → Quit），界面即为中文。" -ForegroundColor Cyan
Write-Host "词表在 patch-ui\translations.json，改完保存即可（注入器监听文件变化，约 0.3 秒内重载，无需重启）。"
Write-Host "卸载：.\uninstall-ui.ps1（界面汉化）、.\uninstall.ps1（回答语言）"
