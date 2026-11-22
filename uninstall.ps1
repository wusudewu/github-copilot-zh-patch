#Requires -Version 5.1
<#
.SYNOPSIS
    卸载 GitHub Copilot 中文补丁，恢复安装前的状态。
.DESCRIPTION
    只删除 copilot-instructions.md 中由本补丁写入的段落，保留你自己的其他指令。
.EXAMPLE
    .\uninstall.ps1
.NOTES
    作者：wusudewu
#>
[CmdletBinding()]
param(
    [string]$CopilotDir = (Join-Path $env:USERPROFILE ".copilot")
)

$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
$startMark = "<!-- github-copilot-zh:start -->"
$endMark = "<!-- github-copilot-zh:end -->"
$blockPattern = "(?s)" + [System.Text.RegularExpressions.Regex]::Escape($startMark) + ".*?" + [System.Text.RegularExpressions.Regex]::Escape($endMark) + "\s*"

$target = Join-Path $CopilotDir "copilot-instructions.md"
if (-not (Test-Path $target)) {
    Write-Host "没有找到 $target，补丁可能已经卸载。" -ForegroundColor Yellow
    exit 0
}

$existing = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)
$cleaned = [System.Text.RegularExpressions.Regex]::Replace($existing, $blockPattern, "").Trim()

if ($cleaned) {
    [System.IO.File]::WriteAllText($target, $cleaned + "`r`n", $utf8)
    Write-Host "已移除补丁段落，保留你的其他指令：$target" -ForegroundColor Green
} else {
    Remove-Item -Force $target
    Write-Host "文件只剩补丁内容，已删除：$target" -ForegroundColor Green
}
