// GitHub Copilot 桌面端中文补丁 · 界面覆盖率度量
// 作者：wusudewu
//
// 逐个界面统计「可见文案」里中文与英文的占比，用来发现翻译薄弱的地方。
// 运行：node patch-ui/coverage.mjs

import { mkdirSync, writeFileSync } from "node:fs";
import { cdpHost, cdpUrl, listAppPages } from "./cdp-port.mjs";
import { productNameRegExp } from "./product-names.mjs";
import { isShortcut } from "./shortcuts.mjs";



// 与 report.mjs 共用一份专有名词名单，避免两边判定相反
const productNames = productNameRegExp();



const looksEnglish = (text) => {
    if (!/[A-Za-z]{2}/.test(text)) return false;
    if (/[\u4e00-\u9fa5]/.test(text)) return false;
    if (productNames.test(text)) return false;
    if (isShortcut(text)) return false;
    if (text.startsWith("@") || text.startsWith("//") || text.startsWith(".") || text.startsWith("`")) return false;
    if (text.includes("/") && !text.includes(" ")) return false;
    if (/^[\w-]+\.(js|ts|json|md|yml|yaml|patch\.yml)$/.test(text)) return false;
    return true;
};

let target;
try {
    target = (await listAppPages())[0];
} catch (error) {
    console.log(error.message);
    process.exit(1);
}
if (!target) {
    console.log("找不到应用页面，请确认 GitHub Copilot 正在运行");
    process.exit(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
// 握手迟迟不回时不能干等：页面正在重建的窗口期也要有兜底
try {
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("连接应用页面超时（5 秒）：页面可能正在重建，稍后再试")), 5000);
        ws.onopen = () => {
            clearTimeout(timer);
            resolve();
        };
        ws.onerror = (event) => {
            clearTimeout(timer);
            reject(new Error("连不上应用页面：" + String(event?.message ?? event)));
        };
    });
} catch (error) {
    console.log(error.message);
    process.exit(1);
}

ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const fn = pending.get(msg.id);
    if (fn) {
        pending.delete(msg.id);
        fn(msg);
    }
};

const send = (method, params = {}) =>
    new Promise((done) => {
        const id = ++nextId;
        pending.set(id, done);
        ws.send(JSON.stringify({ id, method, params }));
    });

const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return reply?.result?.result?.value;
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const click = async (label) => {
    const ok = await evaluate(
        `(() => {
            const els = [...document.querySelectorAll("button, a, [role='button'], [role='link'], [role='tab'], [role='option']")];
            const el = els.find((e) => ((e.innerText || e.getAttribute("aria-label") || "").trim()).startsWith(${JSON.stringify(label)}));
            if (!el) return false;
            el.click();
            return true;
        })()`,
    );
    await wait(1600);
    return ok;
};

const measure = async () =>
    evaluate(`(() => {
        const texts = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            const el = node.parentElement;
            if (el && el.closest("pre, code, script, style, textarea, [contenteditable='true'], .monaco-editor")) continue;
            const text = node.nodeValue.trim();
            if (text.length <= 1) continue;
            const box = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            if (!box || box.width === 0 || box.height === 0) continue;
            texts.push(text);
        }
        return texts;
    })()`);

const surfaces = [
    ["会话 / 首页", null],
    ["拉取请求", "拉取请求"],
    ["议题", "议题"],
    ["自动化", "自动化"],
    ["自定义 · 浏览", "自定义"],
    ["自定义 · 已安装", "已安装"],
    ["设置 · 通用", "设置"],
    ["设置 · 会话", "会话"],
    ["设置 · 主题", "主题"],
    ["设置 · 无障碍", "无障碍"],
    ["设置 · 语音听写", "语音听写"],
    ["设置 · 电脑操作", "电脑操作"],
    ["设置 · 模型提供方", "模型提供方"],
    ["设置 · 实验性功能", "实验性功能"],
    ["设置 · 环境", "环境"],
    ["项目面板", "新建项目"],
    ["新建自动化", "新建自动化"],
];

const rows = [];
const allEnglish = new Set();
for (const [name, label] of surfaces) {
    if (label) await click(label);
    await wait(2200);
    const texts = (await measure()) ?? [];
    const english = texts.filter((t) => looksEnglish(t));
    english.forEach((t) => allEnglish.add(t));
    const chinese = texts.filter((t) => /[\u4e00-\u9fa5]/.test(t));
    const total = texts.length || 1;
    rows.push({
        surface: name,
        total: texts.length,
        chinese: chinese.length,
        english: english.length,
        coverage: Math.round((chinese.length / Math.max(1, chinese.length + english.length)) * 100),
        samples: english.slice(0, 3),
    });
    console.log(
        `${name.padEnd(18)} 文案 ${String(texts.length).padStart(3)} · 中文 ${String(chinese.length).padStart(3)} · 未译 ${String(english.length).padStart(2)} · 覆盖率 ${String(rows.at(-1).coverage).padStart(3)}%` +
            (english.length ? `  ← ${english.slice(0, 2).join(" | ").slice(0, 70)}` : ""),
    );
}

const reports = new URL("./.reports/", import.meta.url);
mkdirSync(reports, { recursive: true });
writeFileSync(new URL("coverage.json", reports), JSON.stringify(rows, null, 2) + String.fromCharCode(10), "utf8");
const overall = Math.round((rows.reduce((sum, r) => sum + r.chinese, 0) / Math.max(1, rows.reduce((sum, r) => sum + r.chinese + r.english, 0))) * 100);
console.log(`\n合计覆盖率：${overall}%（结果写入 patch-ui/.reports/coverage.json）`);
ws.close();
