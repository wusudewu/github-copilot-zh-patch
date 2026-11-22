// GitHub Copilot 桌面端中文补丁 · 术语一致性审计
// 作者：wusudewu
//
// 术语表：英文概念 -> 允许的中文写法。用于发现同一概念被译成两种说法。
// want 列表要收得住自然说法（chat 用「对话」、run 用「跑」都算合规），
// 否则报出来的一堆都是假阳性，真正的分歧反而埋掉了。

import { readFileSync } from "node:fs";

import { PRODUCT_NAME_PATTERNS } from "./product-names.mjs";

let data;
try {
    data = JSON.parse(readFileSync(new URL("./translations.json", import.meta.url), "utf8"));
} catch (error) {
    console.log(`读不到 translations.json：${error.code === "ENOENT" ? "文件不存在，补丁目录不完整" : error.message}`);
    process.exit(1);
}

// 原文里出现产品名时，译文照抄产品名是正确做法，不该判成术语缺失
// 带 .* 的通配条目取字面前缀参与匹配（Azure.* 也要能认出 Azure SRE Agent）
const LITERAL_PRODUCTS = PRODUCT_NAME_PATTERNS.map((name) => name.split(".*")[0]).filter((name) => name.length >= 3);
const mentionsProduct = (text) => LITERAL_PRODUCTS.some((name) => text.includes(name));
const entries = Object.entries(data.dict);

const glossary = [
    { en: /theme/i, want: ["主题", "外观"], note: "theme" },
    { en: /appearance/i, want: ["外观", "主题", "界面"], note: "appearance" },
    { en: /\bsession\b/i, want: ["会话", "对话"], note: "session" },
    { en: /\bchat\b/i, want: ["聊天", "对话", "会话"], note: "chat" },
    { en: /\bagent\b/i, want: ["智能体", "代理", "助手"], note: "agent" },
    { en: /\bskill\b/i, want: ["技能"], note: "skill" },
    { en: /\bplugin\b/i, want: ["插件"], note: "plugin" },
    { en: /extension/i, want: ["扩展"], note: "extension" },
    { en: /automation/i, want: ["自动化", "自动任务"], note: "automation" },
    { en: /\brun(s)?\b/i, want: ["运行记录", "运行", "执行", "跑"], note: "run" },
    { en: /palette/i, want: ["配色", "调色板", "色板", "面板"], note: "palette" },
    { en: /widget/i, want: ["小组件", "控件", "部件"], note: "widget" },
    { en: /repository/i, want: ["仓库", "存储库"], note: "repository" },
    { en: /worktree/i, want: ["工作树", "工作区"], note: "worktree" },
    { en: /prompt/i, want: ["提问", "提示词", "提示"], note: "prompt" },
    { en: /model/i, want: ["模型"], note: "model" },
    { en: /provider/i, want: ["提供方", "服务商", "提供商"], note: "provider" },
    { en: /permission/i, want: ["权限"], note: "permission" },
    { en: /\baccount\b/i, want: ["账号", "帐户", "账户"], note: "account" },
    { en: /notification/i, want: ["通知"], note: "notification" },
    { en: /terminal/i, want: ["终端"], note: "terminal" },
    { en: /canvas/i, want: ["画布"], note: "canvas" },
    { en: /dashboard/i, want: ["仪表盘", "看板"], note: "dashboard" },
    { en: /voice dictation|transcription/i, want: ["语音", "转写", "听写"], note: "voice" },
    { en: /accessib/i, want: ["无障碍"], note: "accessibility" },
];

const findings = [];
for (const { en, want, note } of glossary) {
    const bucket = new Map();
    for (const [english, chinese] of entries) {
        if (!en.test(english)) continue;
        if (mentionsProduct(english)) continue;
        if (!/[\u4e00-\u9fa5]/.test(chinese)) continue;
        const hit = want.find((w) => chinese.includes(w));
        if (!hit) {
            findings.push(["术语缺失", note, english, chinese]);
            continue;
        }
        if (!bucket.has(hit)) bucket.set(hit, []);
        bucket.get(hit).push(`${english} => ${chinese}`);
    }
    // 只有「一种写法才算对」的术语才检查分歧，多写法术语本来就允许并存
    if (bucket.size > 1 && want.length === 1) {
        for (const [label, list] of bucket) findings.push(["写法不统一", note, label, list.slice(0, 3).join(" | ")]);
    }
}

const missing = findings.filter((f) => f[0] === "术语缺失").length;
console.log(`发现: ${findings.length}（术语缺失 ${missing}，写法不统一 ${findings.length - missing}）`);
for (const [kind, note, a, b] of findings) console.log(`[${kind}] ${note} :: ${a} :: ${b}`);

if (findings.length > 0) process.exitCode = 1;
