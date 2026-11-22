// GitHub Copilot 桌面端中文补丁 · 标点与全半角审计
// 作者：wusudewu
//
// 结果写到 .reports/ 下，不往源码目录里丢 audit.json。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const file = new URL("./translations.json", import.meta.url);
let data;
try {
    data = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
    console.log(`读不到 translations.json：${error.code === "ENOENT" ? "文件不存在，补丁目录不完整" : error.message}`);
    process.exit(1);
}

const issues = [];

for (const [en, zh] of Object.entries(data.dict)) {
    // 快捷键条目里的 "," 是键名，不是中文标点
    const isShortcutRow = /Ctrl|Shift|Alt|Control/.test(en);
    if (/[\u4e00-\u9fa5]/.test(zh)) {
        if (/ ,/.test(zh) && !isShortcutRow) issues.push(["空格+逗号", en, zh]);
        if (/ :/.test(zh)) issues.push(["空格+冒号", en, zh]);
        if (/[a-zA-Z0-9],/.test(zh) && !/Ctrl|Shift|Alt|Control/.test(zh)) issues.push(["半角逗号", en, zh]);
        if (/[a-zA-Z0-9];/.test(zh)) issues.push(["半角分号", en, zh]);
        if (/\.\.\./.test(zh)) issues.push(["半角省略号", en, zh]);
        if (/ +[，。；：！？]/.test(zh)) issues.push(["标点前空格", en, zh]);
        if (/！\s*$/.test(zh)) issues.push(["感叹号（慎用）", en, zh]);
        if (/的的|了了|、、/.test(zh)) issues.push(["重复字", en, zh]);
        if (/^\s|\s$/.test(zh)) issues.push(["首尾空格", en, zh]);
    }
    if (zh.includes("  ") && !zh.includes(String.fromCharCode(10))) issues.push(["双空格", en, zh]);
}

const shortcutZh = Object.entries(data.dict).filter(([en]) => /Ctrl|Shift|Alt|Control/.test(en));
for (const [en, zh] of shortcutZh) {
    const english = en.match(/Ctrl \+ (Comma|Backslash|Left bracket|Right bracket|Period|Apostrophe)/);
    if (english && /逗号|方括号|斜杠|句号|引号/.test(zh)) issues.push(["快捷键写法不统一", en, zh]);
}

const reports = new URL("./.reports/", import.meta.url);
mkdirSync(reports, { recursive: true });
writeFileSync(new URL("audit.json", reports), JSON.stringify(issues, null, 2) + "\n", "utf8");

console.log("问题条目:", issues.length);
for (const [kind, en, zh] of issues) console.log(`[${kind}] ${en}  =>  ${zh}`);

if (issues.length > 0) process.exitCode = 1;
