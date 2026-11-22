#Requires -Version 5.1
<#
.SYNOPSIS
    一键恢复：撤销界面汉化和回答语言两层补丁，回到原生英文状态。
.DESCRIPTION
    依次执行 uninstall-ui.ps1（删计划任务、停注入器、删 WebView2 策略）
    和 uninstall.ps1（移除用户级中文指令）。可重复执行。
.EXAMPLE
    .\restore.ps1
.NOTES
    作者：wusudewu
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host ""
Write-Host "开始撤销补丁" -ForegroundColor Cyan
Write-Host ("=" * 44) -ForegroundColor DarkGray

# 两层互不依赖：前一层失败也要把后一层做完，别让人停在「卸载一半」的状态
foreach ($step in @("uninstall-ui.ps1", "uninstall.ps1")) {
    try {
        & (Join-Path $root $step)
    } catch {
        Write-Host "$step 出错：$($_.Exception.Message)" -ForegroundColor Red
    }
}

Write-Host ""
Write-Host "全部撤销完成。重启 GitHub Copilot 后界面与回答都恢复原样。" -ForegroundColor Green
Write-Host "想重新启用，双击 一键安装.cmd 即可。" -ForegroundColor DarkGray
Write-Host ""
