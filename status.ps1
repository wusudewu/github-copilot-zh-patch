#Requires -Version 5.1
<#
.SYNOPSIS
    查看 GitHub Copilot 中文补丁当前状态。
.DESCRIPTION
    依次检查：回答语言指令、WebView2 调试策略、计划任务、注入器进程、
    调试端口是否可达、词表与漏译记录条数。只读，不修改任何东西。
.EXAMPLE
    .\status.ps1
.NOTES
    作者：wusudewu
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$taskName = "CopilotZhPatch"

function Line($state, $label, $detail) {
    $mark = if ($state) { "[ OK ]" } else { "[ -- ]" }
    $color = if ($state) { "Green" } else { "Yellow" }
    Write-Host ("{0} {1}" -f $mark, $label) -ForegroundColor $color -NoNewline
    if ($detail) { Write-Host ("  " + $detail) -ForegroundColor DarkGray } else { Write-Host "" }
}

Write-Host ""
Write-Host "GitHub Copilot 中文补丁 · 状态" -ForegroundColor Cyan
Write-Host ("=" * 44) -ForegroundColor DarkGray

# 1. 回答语言指令
$instructions = Join-Path $env:USERPROFILE ".copilot\copilot-instructions.md"
$installed = (Test-Path $instructions) -and ((Get-Content $instructions -Raw -Encoding UTF8 -ErrorAction SilentlyContinue) -like "*github-copilot-zh:start*")
$langText = ""
if ($installed) {
    $content = Get-Content $instructions -Raw -Encoding UTF8
    if ($content -like "*繁體*") { $langText = "繁體中文" } elseif ($content -like "*简体中文*") { $langText = "简体中文" }
}
Line $installed "回答用中文" $(if ($installed) { "指令文件已写入（$langText）" } else { "未找到 $instructions" })

# 2. WebView2 调试策略
$policyKey = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
$policy = $null
if (Test-Path $policyKey) { $policy = (Get-ItemProperty -Path $policyKey -ErrorAction SilentlyContinue)."github.exe" }
Line ([bool]$policy) "界面汉化策略" $(if ($policy) { "已写入（随机端口，仅本机）" } else { "未写入 WebView2 策略" })

# 3. 计划任务
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
$taskPath = ""
if ($task) { $taskPath = ($task.Actions | Select-Object -First 1).Arguments }
$selfInjector = Join-Path $root "patch-ui\inject.mjs"
$taskHere = $task -and $taskPath -and ($taskPath.Trim('"') -eq $selfInjector)
Line ([bool]$task) "登录自启动任务" $(if ($task) {
        if ($taskHere) { "已注册，指向本文件夹" } else { "已注册，但指向别处：$taskPath" }
    } else { "未注册计划任务 $taskName" })

if ($task -and $taskPath -and -not $taskHere) {
    Line $false "当前不是部署树" "计划任务跑的是 $($taskPath.Trim('"'))；本面板检查的是 $selfInjector，结果不代表实际生效情况"
}

# 4. 注入器进程（只认本目录这一份：别的项目同名 inject.mjs 单独提示，不混进「实例数」）
$injectorPath = [System.IO.Path]::GetFullPath($selfInjector)
$allInjectors = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and ($_.CommandLine -like "*inject.mjs*") })
$procs = @($allInjectors | Where-Object { $_.CommandLine -like ("*" + $injectorPath + "*") })
$foreign = @($allInjectors | Where-Object { -not ($_.CommandLine -like ("*" + $injectorPath + "*")) })

# 心跳文件既反映「被外部强杀」这种来不及写日志的退出，也用来识别「进程活着但事件循环冻住」
$statePath = Join-Path $root "patch-ui\inject.state.json"
$state = $null
$stateBroken = $false
if (Test-Path $statePath) {
    try { $state = Get-Content $statePath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $state = $null; $stateBroken = $true }
}
$beatAge = $null
if ($state -and $state.updatedAt) {
    try { $beatAge = ((Get-Date) - ([datetime]$state.updatedAt).ToLocalTime()).TotalSeconds } catch { $beatAge = $null }
}
# 注入器每 30 秒刷一次心跳；超过 3 分钟没动，就当它冻结（与锁的 3 分钟 TTL 同族）
$frozen = ($procs.Count -eq 1) -and ($null -ne $beatAge) -and ($beatAge -gt 180)

if ($frozen) {
    Line $false "注入器进程" "PID $($procs[0].ProcessId) 在跑但心跳已停 $([int]$beatAge) 秒（疑似事件循环冻结；锁 3 分钟后允许新实例接管）"
} elseif ($procs.Count -eq 1) {
    Line $true "注入器进程" "运行中（PID $($procs[0].ProcessId)）"
} elseif ($procs.Count -gt 1) {
    Line $false "注入器进程" "有 $($procs.Count) 个实例，建议运行一键安装修正"
} else {
    Line $false "注入器进程" "没有在运行"
}
if ($foreign.Count -gt 0) {
    Line $false "其他目录的 inject.mjs" "另有 $($foreign.Count) 个进程（PID $(($foreign.ProcessId) -join ', ')）不在本补丁目录，未计入上面的结果"
}

if ($state) {
    if ($procs.Count -eq 0) {
        $beat = ([datetime]$state.updatedAt).ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")
        if ($state.stoppedAt) {
            $stopped = ([datetime]$state.stoppedAt).ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")
            $why = if ($state.reason) { $state.reason } else { "未记录" }
            $kind = switch -Regex ($why) {
                "^signal:" { "收到停止信号 " + $why.Substring(7) }
                "^uninstall" { "卸载脚本停止的" }
                "^install-takeover" { "安装脚本接管时停止的" }
                "^crash:" { "崩溃退出（" + $why + "）" }
                default { "原因 " + $why }
            }
            Line $true "上次运行" "PID $($state.pid)，$stopped 停止（$kind），最后心跳 $beat"
        } else {
            Line $false "上次运行" "PID $($state.pid)，最后一次心跳 $beat（没有停止记录：多为系统关机/重启，或被 -Force 强杀）"
        }
    } elseif ([int]$procs[0].ProcessId -ne [int]$state.pid) {
        Line $false "心跳文件" "记录 PID $($state.pid)，当前进程 PID $($procs[0].ProcessId)"
    }
} elseif ($stateBroken) {
    Line $false "心跳文件" "inject.state.json 解析失败"
}

# 5. 调试端口
$portFile = Join-Path $env:LOCALAPPDATA "com.github.githubapp\EBWebView\DevToolsActivePort"
$port = $null
if (Test-Path $portFile) { $port = (Get-Content $portFile -TotalCount 1 -Encoding UTF8).Trim() }
$portOk = $false
if ($port) {
    try {
        $null = Invoke-WebRequest -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 3 -UseBasicParsing
        $portOk = $true
    } catch { $portOk = $false }
}
$portState = if (-not $port) { "未找到 DevToolsActivePort，说明 Copilot 没运行过或策略未生效" }
elseif ($portOk -and $policy) { "端口 $port，可连接" }
elseif ($portOk) { "端口 $port 仍可连接（策略已删，重启 Copilot 后关闭）" }
else { "端口 $port，连不上（Copilot 可能没启动）" }
Line $portOk "应用调试端口" $portState

# 6. 词表与漏译
$dictPath = Join-Path $root "patch-ui\translations.json"
$dictInfo = "词表缺失"
if (Test-Path $dictPath) {
    try {
        $json = Get-Content $dictPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $dictInfo = "整句 $(@($json.dict.PSObject.Properties).Count) 条，动态规则 $(@($json.rules).Count) 条"
        Line $true "词表" $dictInfo
    } catch {
        Line $false "词表" "translations.json 解析失败：$($_.Exception.Message)"
    }
} else {
    Line $false "词表" $dictInfo
}
$misses = Join-Path $root "patch-ui\misses.json"
if (Test-Path $misses) {
    try { Line $true "漏译候选" "$((Get-Content $misses -Raw -Encoding UTF8 | ConvertFrom-Json).Count) 条（可运行 report.mjs 查看）" } catch { Line $false "漏译候选" "misses.json 解析失败" }
} else {
    Line $true "漏译候选" "暂无记录"
}

# 7. 注入器日志
$logPath = Join-Path $root "patch-ui\inject.log"
if (Test-Path $logPath) {
    $last = Get-Content $logPath -Tail 1 -Encoding UTF8 -ErrorAction SilentlyContinue
    Line $true "最近日志" $last
} else {
    Line $false "最近日志" "还没有日志（注入器未启动过）"
}

Write-Host ""
Write-Host "提示：改写回答语言用 一键安装.cmd，撤销全部改动用 一键恢复.cmd。" -ForegroundColor DarkGray
Write-Host ""
