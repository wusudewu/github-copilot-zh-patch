// GitHub Copilot 桌面端中文补丁 · 功能回归自测
// 作者：wusudewu

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cdpHost, cdpUrl, listAppPages } from "./cdp-port.mjs";
import { acquireTestLock } from "./test-lock.mjs";

// 测试锁带心跳与 TTL，见 test-lock.mjs：被硬杀后不会永久挡住下一次运行
const testLock = join(dirname(fileURLToPath(import.meta.url)), "test.lock");
await acquireTestLock(testLock, "自测");

// 汉化补丁自测：需要 GitHub Copilot 正在运行、注入器已启动。
// 运行：node patch-ui/selftest.mjs


const results = [];
const record = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
    lastFinishedCheck = name;
};

async function pageTarget() {
    return (await listAppPages())[0];
}

function client(url) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        let id = 0;
        const pending = new Map();
        const handlers = new Map();
        // 握手静默挂起时会一直等下去，还占着 test.lock 到 TTL 过期
        const openTimer = setTimeout(() => reject(new Error("连接应用页面超时（5 秒）：页面可能正在重建，稍后再试")), 5000);
        ws.onopen = () => {
            clearTimeout(openTimer);
            resolve({
                ws,
                on: (method, fn) => handlers.set(method, fn),
                send: (method, params = {}) =>
                    new Promise((done) => {
                        const mid = ++id;
                        // 没有超时的话，CDP 一旦不回包（页面卡死、目标被销毁）测试会永久挂住
                        const timer = setTimeout(() => {
                            if (!pending.has(mid)) return;
                            pending.delete(mid);
                            done({ error: method + " timeout" });
                        }, 15000);
                        pending.set(mid, (reply) => {
                            clearTimeout(timer);
                            done(reply);
                        });
                        ws.send(JSON.stringify({ id: mid, method, params }));
                    }),
            });
        };
        ws.onerror = (e) => {
            clearTimeout(openTimer);
            reject(new Error(String(e?.message ?? e)));
        };
        ws.onmessage = (event) => {
            const msg = JSON.parse(event.data);
            if (msg.id && pending.has(msg.id)) {
                pending.get(msg.id)(msg);
                pending.delete(msg.id);
                return;
            }
            const fn = handlers.get(msg.method);
            if (fn) fn(msg.params);
        };
    });
}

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
const c = await client(target.webSocketDebuggerUrl);
await c.send("Page.enable");
// 窗口最小化/被遮挡时 getBoundingClientRect 全是 0，会让「输入框可用」这类检查假失败
await c.send("Page.bringToFront");

await c.send("Runtime.enable");

const exceptions = [];
// 记下每条异常发生在哪条检查之后、什么时候：聚合断言只说「有一条例外」时根本定位不到步骤
let lastFinishedCheck = "（还没开始检查）";
c.on("Runtime.exceptionThrown", (p) =>
    exceptions.push({ at: new Date().toISOString(), after: lastFinishedCheck, text: p?.exceptionDetails?.text ?? "unknown" }),
);

const evaluate = async (expr, ms = 12000) => {
    const reply = await Promise.race([
        c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }),
        new Promise((r) => setTimeout(() => r({ timeout: true }), ms)),
    ]);
    if (reply?.timeout) return { timeout: true };
    if (reply?.result?.exceptionDetails) return { error: reply.result.exceptionDetails.text };
    return { value: reply?.result?.result?.value };
};

const text = async () => String((await evaluate("document.body.innerText")).value ?? "");

// 中文计数走码位区间，避免正则转义在层层脚本里被吃掉
const chineseCount = (value) => {
    let count = 0;
    for (const ch of String(value)) {
        const code = ch.codePointAt(0);
        if (code >= 0x4e00 && code <= 0x9fa5) count += 1;
    }
    return count;
};

// 刷新后帧上下文重建有抖动窗口，单次取值会偶发拿到空串；按 waitForReady 的风格轮询到中文齐了再断言
const waitForChinese = async (min = 20, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const body = await text();
        const count = chineseCount(body);
        if (count >= min || Date.now() > deadline) return { body, count };
        await wait(400);
    }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 页面刚导航/刚刷新时正文和注入都还没到位，等到位再断言，避免时序假失败
const waitForReady = async (timeoutMs = 12000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const probe = await c.send("Runtime.evaluate", {
            expression: "document.body && document.body.innerText.length > 40 && typeof window.__copilotZhVersion === 'string'",
            returnByValue: true,
        });
        if (probe?.result?.result?.value === true) return true;
        if (Date.now() > deadline) return false;
        await new Promise((r) => setTimeout(r, 400));
    }
};
const key = async (k, code, mods = 0) => {
    await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, modifiers: mods, windowsVirtualKeyCode: 0 });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers: mods, windowsVirtualKeyCode: 0 });
    await wait(1500);
};

const clickLabel = async (label, selector = "button, a, [role='button'], [role='link'], [role='tab'], [role='option'], [role='menuitem']") => {
    const out = await evaluate(
        `(() => {
            const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})];
            const el = nodes.find((n) => ((n.innerText || n.getAttribute("aria-label") || "").trim()).startsWith(${JSON.stringify(label)}));
            if (!el) return false;
            el.click();
            return true;
        })()`,
        8000,
    );
    await wait(1600);
    return out.value === true;
};

// 注入器刚重启时页面还没注入完，等它挂上版本号再开始测，否则前几项会假失败
for (let i = 0; i < 20; i += 1) {
    const probe = await c.send("Runtime.evaluate", { expression: "typeof window.__copilotZhVersion === 'string'", returnByValue: true });
    if (probe?.result?.result?.value === true) break;
    await wait(500);
}

// 清理残留弹窗，避免上一次操作留下的对话框影响导航类检查
for (let i = 0; i < 3; i += 1) {
    await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
    await wait(400);
}
await c.send("Page.bringToFront");
await c.send("Page.navigate", { url: "http://tauri.localhost/" });
await wait(3000);
await waitForReady();

const VERSION = await evaluate("window.__copilotZhVersion || ''");
record("注入脚本已加载", typeof VERSION.value === "string" && VERSION.value.startsWith("v"), String(VERSION.value));

// 页面里的版本号必须等于「当前词表 + 当前 SOURCE_VERSION」的指纹：
// 先改词表再跑自测、或注入器还跑着旧脚本时，这条会立刻暴露，报告不会失真。
const expectedVersion = (() => {
    const data = JSON.parse(readFileSync(new URL("./translations.json", import.meta.url), "utf8"));
    const src = readFileSync(new URL("./inject.mjs", import.meta.url), "utf8");
    const sourceVersion = Number(/const SOURCE_VERSION = (\d+);/.exec(src)?.[1] ?? 0);
    const fingerprint = JSON.stringify({
        dict: data.dict,
        rules: data.rules,
        context: data.context ?? [],
        ignore: data.ignore ?? [],
        SOURCE_VERSION: sourceVersion,
    });
    let hash = 5381;
    for (let i = 0; i < fingerprint.length; i += 1) hash = ((hash * 33) ^ fingerprint.charCodeAt(i)) >>> 0;
    return "v" + hash.toString(16);
})();
record("注入版本与当前词表一致", VERSION.value === expectedVersion, `页面 ${VERSION.value} / 词表 ${expectedVersion}`);

await waitForReady();
const sidebar = await evaluate(
    `(() => [...document.querySelectorAll("nav a, nav button, [role='navigation'] a, [role='navigation'] button")].map((e) => (e.innerText || "").trim()).filter(Boolean).slice(0, 8))()`,
);
const navItems = sidebar.value ?? [];
record("侧边栏为中文", navItems.some((t) => /新建|拉取请求|议题|自动化|自定义|项目|会话|聊天/.test(t)), navItems.join(" / ").slice(0, 80));

for (const [label, path] of [
    ["拉取请求", "/pulls"],
    ["议题", "/issues"],
    ["自动化", "/workflows"],
    ["自定义", "/extensions"],
]) {
    await clickLabel(label);
    await waitForReady();
    const current = String((await evaluate("location.pathname")).value ?? "");
    const body = await text();
    record(`页面可打开：${label}`, current.startsWith(path) || body.length > 20, `${current} · ${body.split("\n").filter(Boolean).length} 行`);
}

await key("k", "KeyK", 2);
const searchOpen = await text();
record("搜索面板可打开", /搜索/.test(searchOpen) && /命令|项目|会话|设置/.test(searchOpen), "");
await key("Escape", "Escape");

await waitForReady();
record("设置面板可打开", await clickLabel("设置"), "");
await waitForReady();
const sections = ["通用", "账号", "会话", "主题", "无障碍", "语音听写", "电脑操作", "模型提供方", "实验性功能", "环境"];
let sectionOk = 0;
for (const s of sections) {
    if (await clickLabel(s)) {
        const body = await text();
        if (body.length > 40) sectionOk += 1;
    }
}
record(`设置小节可切换（${sectionOk}/${sections.length}）`, sectionOk >= sections.length - 1, "");
await key("Escape", "Escape");

await clickLabel("自定义");
let tabOk = 0;
for (const t of ["浏览", "已安装", "添加"]) {
    if (await clickLabel(t)) {
        const body = await text();
        if (body.length > 40) tabOk += 1;
    }
}
record(`自定义分页可切换（${tabOk}/3）`, tabOk >= 2, "");

await c.send("Page.bringToFront");
await c.send("Page.navigate", { url: "http://tauri.localhost/" });
await wait(4000);
let boxes = await evaluate(`(() => [...document.querySelectorAll("textarea, [contenteditable='true']")].filter((e) => e.getBoundingClientRect().height > 8).length)()`);
if (boxes.value === 0) {
    await key("N", "KeyN", 10);
    boxes = await evaluate(`(() => [...document.querySelectorAll("textarea, [contenteditable='true']")].filter((e) => e.getBoundingClientRect().height > 8).length)()`);
}
record("输入框可用", Number(boxes.value) > 0, `可见输入区 ${boxes.value ?? 0} 个`);

const boxRect = await evaluate(
    `(() => {
        const box = [...document.querySelectorAll("textarea, [contenteditable='true']")].find((e) => e.getBoundingClientRect().height > 8);
        if (!box) return null;
        const r = box.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`,
);
if (boxRect.value) {
    // 用 JS 直接聚焦再 insertText：坐标点击在页面刚导航或布局位移时会落空
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const focused = await evaluate(
            `(() => {
                const box = [...document.querySelectorAll("textarea, [contenteditable='true']")].find((e) => e.getBoundingClientRect().height > 8);
                if (!box) return false;
                box.focus();
                return document.activeElement === box;
            })()`,
        );
        if (focused.value !== true) { await wait(500); continue; }
        await wait(300);
        await c.send("Input.insertText", { text: "测试输入" });
        await wait(900);
        const typedNow = await evaluate(
            `(() => {
                const box = [...document.querySelectorAll("textarea, [contenteditable='true']")].find((e) => e.getBoundingClientRect().height > 8);
                return !!box && String(box.value ?? box.textContent ?? "").indexOf("测试输入") >= 0;
            })()`,
        );
        if (typedNow.value === true) break;
    }
}
const typed = await evaluate(
    `(() => {
        const box = [...document.querySelectorAll("textarea, [contenteditable='true']")].find((e) => e.getBoundingClientRect().height > 8);
        if (!box) return "none";
        const value = (box.value ?? box.textContent ?? "").trim();
        return value.indexOf("测试输入") >= 0 ? "ok" : "rejected:" + value.slice(0, 20);
    })()`,
);
await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
await wait(600);
record("输入内容可写入并清空", typed.value === "ok", String(typed.value));

const dynamic = await evaluate(
    `(async () => {
        const el = document.createElement("button");
        el.textContent = "Cancel";
        document.body.appendChild(el);
        await new Promise((r) => setTimeout(r, 700));
        const out = el.textContent;
        el.remove();
        return out;
    })()`,
);
record("新增节点会被翻译", dynamic.value === "取消", String(dynamic.value));

const placeholder = await evaluate(
    `(async () => {
        const input = document.createElement("input");
        input.setAttribute("placeholder", "Cancel");
        input.style.width = "120px";
        document.body.appendChild(input);
        await new Promise((r) => setTimeout(r, 700));
        const out = input.getAttribute("placeholder");
        input.remove();
        return out;
    })()`,
);
record("输入框 placeholder 被翻译", placeholder.value === "取消", String(placeholder.value));

const guarded = await evaluate(
    `(async () => {
        const pre = document.createElement("pre");
        pre.textContent = "Cancel";
        document.body.appendChild(pre);
        await new Promise((r) => setTimeout(r, 700));
        const out = pre.textContent;
        pre.remove();
        return out;
    })()`,
);
record("代码块不被翻译", guarded.value === "Cancel", String(guarded.value));

await c.send("Page.reload");
await waitForReady(15000);
const afterReload = await evaluate("window.__copilotZhVersion || ''");
const { body: bodyAfter, count: chineseAfter } = await waitForChinese();
// 刷新后落在哪条路由取决于应用恢复的会话，断言不能绑定具体文案（之前卡在「侧边栏」四个字上假失败），
// 只要求新文档里脚本重新跑起来、正文里确实有中文
record(
    "刷新后仍汉化",
    String(afterReload.value).startsWith("v") && chineseAfter > 20,
    `${afterReload.value} · 正文中文 ${chineseAfter} 字 · ${String(bodyAfter).split(String.fromCharCode(10)).filter(Boolean).length} 行`,
);

record(
    "无未捕获异常",
    exceptions.length === 0,
    exceptions.slice(0, 2).map((e) => `${e.text}（发生在「${e.after}」之后，${e.at}）`).join(" | "),
);

const t0 = Date.now();
await evaluate("document.body.innerText.length");
const latency = Date.now() - t0;
record("页面响应正常", latency < 2000, `${latency}ms`);

writeFileSync(new URL("./test-results.json", import.meta.url), JSON.stringify(results, null, 2), "utf8");
const failed = results.filter((r) => !r.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
c.ws.close();
// 有失败项就回非零，自动化里才能靠退出码判定
process.exit(failed.length ? 1 : 0);
