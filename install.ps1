#Requires -Version 5.1
<#
.SYNOPSIS
    为 GitHub Copilot 桌面端打中文补丁。
.DESCRIPTION
    把语言要求写入桌面端的用户级指令文件 %USERPROFILE%\.copilot\copilot-instructions.md。
    桌面端每个会话（普通聊天和仓库会话）都会拼进这份指令，所以写到这里就是全局生效。
    只改配置，不装插件，不改程序文件。可重复执行，不会产生重复段落。
.EXAMPLE
    .\install.ps1
    .\install.ps1 -Language traditional
.NOTES
    作者：wusudewu
#>
[CmdletBinding()]
param(
    [ValidateSet("simplified", "traditional")]
    [string]$Language = "simplified",
    [string]$CopilotDir = (Join-Path $env:USERPROFILE ".copilot")
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$utf8 = New-Object System.Text.UTF8Encoding($false)
$startMark = "<!-- github-copilot-zh:start -->"
$endMark = "<!-- github-copilot-zh:end -->"
$blockPattern = "(?s)" + [System.Text.RegularExpressions.Regex]::Escape($startMark) + ".*?" + [System.Text.RegularExpressions.Regex]::Escape($endMark) + "\s*"

New-Item -ItemType Directory -Force -Path $CopilotDir | Out-Null

$source = if ($Language -eq "traditional") { "patch\instructions.zh-Hant.md" } else { "patch\instructions.zh.md" }
$block = [System.IO.File]::ReadAllText((Join-Path $root $source), [System.Text.Encoding]::UTF8).Trim()

$target = Join-Path $CopilotDir "copilot-instructions.md"
$existing = ""
if (Test-Path $target) {
    $existing = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)
    $existing = [System.Text.RegularExpressions.Regex]::Replace($existing, $blockPattern, "").Trim()
}

$merged = if ($existing) { $existing + "`r`n`r`n" + $block + "`r`n" } else { $block + "`r`n" }
[System.IO.File]::WriteAllText($target, $merged, $utf8)

Write-Host "中文补丁已写入：$target" -ForegroundColor Green
Write-Host ""
Write-Host "验证：在 Copilot 里新建会话，问一句「中文补丁生效了吗」，用中文回答即生效。" -ForegroundColor Cyan
Write-Host "卸载：.\uninstall.ps1"
