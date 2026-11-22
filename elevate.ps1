#Requires -Version 5.1
<#
.SYNOPSIS
    以管理员身份重新启动同目录下的某个脚本（供 .cmd 一键入口调用）。
.DESCRIPTION
    需要管理员权限的脚本（写 HKLM 策略、注册计划任务）用这个包一层，
    双击 .cmd 时由它弹出 UAC，用户确认后在新窗口里执行并保留窗口输出。
.EXAMPLE
    .\elevate.ps1 -Script install-ui.ps1
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Script
)

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = Join-Path $here $Script

if (-not (Test-Path $target)) {
    throw "找不到脚本：$target"
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($isAdmin) {
    & $target
    # 目标脚本没调用过原生程序时，$LASTEXITCODE 还是上一条命令的残留值，
    # 直接回传会把无关的退出码带给 .cmd 入口；$? 才是「它自己有没有报错」
    if ($?) { exit 0 } else { exit 1 }
}

$arguments = @(
    "-NoProfile"
    "-ExecutionPolicy", "Bypass"
    "-NoExit"
    "-File", "`"$target`""
)
Start-Process -FilePath "powershell" -Verb RunAs -ArgumentList $arguments | Out-Null
Write-Host "已弹出管理员授权窗口；确认后补丁会在新窗口里继续，窗口不会自动关闭。" -ForegroundColor Cyan
