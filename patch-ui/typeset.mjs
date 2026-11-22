// GitHub Copilot 桌面端中文补丁 · 中英混排空格检查
// 作者：wusudewu
//
// 默认只报告；加 --apply 才会改写 translations.json，改写前先备份到 .reports/。

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = new URL("./translations.json", import.meta.url);
let raw;
try {
    raw = readFileSync(file, "utf8");
} catch (error) {
    console.log(`读不到 translations.json：${error.code === "ENOENT" ? "文件不存在，补丁目录不完整" : error.message}`);
    process.exit(1);
}
const data = JSON.parse(raw);

// 中文排版：中文字符与拉丁字母/数字相邻时补一个空格（快捷键、路径、标点旁除外）。
const CJK = "\\u4e00-\\u9fa5";
const needsSpaceAfterCjk = new RegExp(`([${CJK}])([A-Za-z0-9])`, "g");
const needsSpaceBeforeCjk = new RegExp(`([A-Za-z0-9])([${CJK}])`, "g");

// 不需要额外白名单：规则只在「中文 ↔ 拉丁/数字」的边界插空格，
// 快捷键、URL、路径内部没有中文相邻，天然不受影响。

const fixTypography = (value) => {
    let out = value;
    const before = out;
    out = out.replace(needsSpaceAfterCjk, (m, cjk, latin) => `${cjk} ${latin}`);
    out = out.replace(needsSpaceBeforeCjk, (m, latin, cjk) => `${latin} ${cjk}`);
    if (before === out) return null;
    return out;
};

const changed = [];
for (const [en, zh] of Object.entries(data.dict)) {
    if (!new RegExp(`[${CJK}]`).test(zh)) continue;
    const fixed = fixTypography(zh);
    if (fixed) changed.push([en, zh, fixed]);
}

console.log("需要补空格的条目:", changed.length);
for (const [en, before, after] of changed.slice(0, 25)) {
    console.log(`  ${before}\n→ ${after}`);
}

if (process.argv.includes("--apply")) {
    // 改写词表前先留一份原件：--apply 是批量改文案，敲错一次就得靠备份回退
    const reports = new URL("./.reports/", import.meta.url);
    mkdirSync(reports, { recursive: true });
    const backup = new URL(`translations.${new Date().toISOString().replace(/[:.]/g, "-")}.json`, reports);
    writeFileSync(backup, raw, "utf8");

    let applied = 0;
    for (const [en, before, after] of changed) {
        data.dict[en] = after;
        applied += 1;
    }
    data._meta = {
        ...(data._meta ?? {}),
        author: "wusudewu",
        counts: { dict: Object.keys(data.dict).length, rules: data.rules.length, context: (data.context || []).length },
    };
    writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
    console.log(`已应用 ${applied} 条，原文件备份在 ${fileURLToPath(backup)}`);

    // 备份只留最近 5 份：每次 --apply 都留一份会无限堆积
    const stale = readdirSync(reports)
        .filter((name) => name.startsWith("translations.") && name.endsWith(".json"))
        .sort()
        .slice(0, -5);
    for (const name of stale) rmSync(new URL(name, reports), { force: true });
    if (stale.length) console.log(`轮转掉 ${stale.length} 份旧备份（最多保留 5 份）`);
}

if (changed.length > 0) process.exitCode = 1;
