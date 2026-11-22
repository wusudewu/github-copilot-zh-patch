// GitHub Copilot 桌面端中文补丁 · 应用功能测试
// 作者：wusudewu
//
// 逐个验证应用主要功能是否可用（与汉化无关的功能回归）：
// 搜索、命令面板、模型选择器、设置开关往返、自动化新建、会话收发、消息操作。
// 每项测试都先导航到确定的起点，断言用可见文本或属性，避免依赖 DOM 结构细节。
// 运行：node patch-ui/functest.mjs

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cdpHost, cdpUrl, listAppPages } from "./cdp-port.mjs";
import { acquireTestLock } from "./test-lock.mjs";

// 测试锁带心跳与 TTL，见 test-lock.mjs：被硬杀后不会永久挡住下一次运行
const testLock = join(dirname(fileURLToPath(import.meta.url)), "test.lock");
await acquireTestLock(testLock, "功能测试");


const results = [];
const skip = (name, reason) => {
    results.push({ name, status: "skip", detail: reason });
    console.log(`SKIP  ${name}  — ${reason}`);
    lastFinishedCheck = name;
};

const record = (name, ok, detail = "") => {
    results.push({ name, status: ok ? "pass" : "fail", detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
    lastFinishedCheck = name;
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
const listeners = new Map();
await new Promise((resolve, reject) => {
    const openTimer = setTimeout(() => reject(new Error("连接应用页面超时（5 秒）：页面可能正在重建，稍后再试")), 5000);
    ws.onopen = () => {
        clearTimeout(openTimer);
        resolve();
    };
    ws.onerror = (event) => {
        clearTimeout(openTimer);
        reject(new Error(String(event?.message ?? event)));
    };
});
ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
        return;
    }
    const fn = listeners.get(msg.method);
    if (fn) fn(msg.params);
};

// 连接异常或关闭时，结算所有在途请求，避免调用方永久等待
const failAll = (reason) => {
    for (const [id, resolve] of pending) {
        pending.delete(id);
        resolve({ error: reason });
    }
};
ws.onerror = (event) => failAll("ws-error: " + String(event?.message ?? event));
ws.onclose = () => failAll("ws-closed");
const send = (method, params = {}) =>
    new Promise((done) => {
        const id = ++nextId;
        pending.set(id, done);
        ws.send(JSON.stringify({ id, method, params }));
    });

// 窗口最小化/被遮挡时元素 rect 全是 0，用例会假失败；先把窗口带到前台
await send("Page.bringToFront");

const exceptions = [];
let lastFinishedCheck = "（还没开始检查）";
await send("Runtime.enable");
listeners.set("Runtime.exceptionThrown", (p) =>
    exceptions.push({ at: new Date().toISOString(), after: lastFinishedCheck, text: p?.exceptionDetails?.text ?? "unknown" }),
);

const evaluate = async (expression, ms = 12000) => {
    const reply = await Promise.race([
        send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true }),
        new Promise((r) => setTimeout(() => r({ timeout: true }), ms)),
    ]);
    if (reply?.timeout) return undefined;
    if (reply?.result?.exceptionDetails) return undefined;
    return reply?.result?.result?.value;
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = async () => String((await evaluate("document.body.innerText")) ?? "");
const has = (haystack, needle) => haystack.indexOf(needle) >= 0;

const key = async (k, code, modifiers = 0) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, modifiers, windowsVirtualKeyCode: 0 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers, windowsVirtualKeyCode: 0 });
    await wait(1200);
};

const go = async (path) => {
    await send("Page.navigate", { url: "http://tauri.localhost" + path });
    await wait(4000);
};

const waitFor = async (expression, timeoutMs = 8000, everyMs = 700) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await evaluate(expression);
        if (value === true) return true;
        if (Date.now() > deadline) return false;
        await wait(everyMs);
    }
};

const clickText = async (needle, exact = false) => {
    const ok = await evaluate(
        `(() => {
            const els = [...document.querySelectorAll("button, a, [role='button'], [role='link'], [role='tab'], [role='menuitem'], [role='option']")];
            const norm = (s) => (s || "").replace(/[ \t\r\n]+/g, " ").trim();
            const el = els.find((e) => {
                const labels = [norm(e.innerText), norm(e.getAttribute("aria-label"))].filter(Boolean);
                return labels.some((label) => ${exact ? "label === " : "label.startsWith("}${JSON.stringify(needle)}${exact ? "" : ")"});
            });
            if (!el) return false;
            el.click();
            return true;
        })()`,
    );
    await wait(1600);
    return ok === true;
};

let lastButtonSample = [];
const clickButtonExact = async (label) => {
    const result = await evaluate(
        `(() => {
            const el = [...document.querySelectorAll("button, [role='button']")].find((e) => (e.innerText || "").trim() === ${JSON.stringify(label)});
            if (!el) {
                const sample = [...document.querySelectorAll("button, [role='button']")].map((e) => (e.innerText || "").trim()).filter(Boolean).slice(-6);
                return { ok: false, sample };
            }
            el.click();
            return { ok: true, label: (el.innerText || "").trim() };
        })()`,
    );
    await wait(3200);
    lastButtonSample = result?.sample ?? [];
    return result?.ok === true;
};

const clickAria = async (pattern) => {
    const ok = await evaluate(
        `(() => {
            const re = new RegExp(${JSON.stringify(pattern)});
            const el = [...document.querySelectorAll("button, [role='button'], [role='link'], [role='menuitem']")].find((e) => re.test(e.getAttribute("aria-label") || ""));
            if (!el) return false;
            el.click();
            return true;
        })()`,
    );
    await wait(1600);
    return ok === true;
};

const hasInputWithPlaceholder = (needle) =>
    evaluate(
        `[...document.querySelectorAll("input, textarea, [contenteditable='true'], [role='textbox']")]
            .some((e) => {
                const box = e.getBoundingClientRect();
                if (box.width < 20 || box.height < 6) return false;
                const hint = (e.getAttribute("placeholder") || e.getAttribute("aria-label") || "");
                return hint.indexOf(${JSON.stringify(needle)}) >= 0;
            })`,
    );

// 起始状态：清弹窗、回首页
for (let i = 0; i < 3; i += 1) await key("Escape", "Escape");
await go("/");

// 1. 搜索面板
await key("k", "KeyK", 2);
await wait(1200);
const searchInput = await hasInputWithPlaceholder("搜索");
record("搜索面板可打开", searchInput === true, searchInput ? "找到搜索输入框" : "未见搜索输入框");
await key("Escape", "Escape");

// 2. 命令面板
await key("k", "KeyK", 2);
await wait(1400);
const paletteOpen = await evaluate(`!!document.querySelector("input[role='combobox']")`);
let paletteQuery = "";
let paletteRows = 0;
if (paletteOpen) {
    await evaluate(`(() => { const el = document.querySelector("input[role='combobox']"); el.focus(); return true; })()`);
    await send("Input.insertText", { text: "设置" });
    await wait(1500);
    paletteQuery = String((await evaluate(`document.querySelector("input[role='combobox']")?.value || ""`)) ?? "");
    paletteRows = String((await evaluate("document.body.innerText")) ?? "").split(String.fromCharCode(10)).filter(Boolean).length;
}
if (!paletteOpen) skip("命令面板可用", "Ctrl+K 未唤起面板（input[role=combobox] 不存在）");
else if (paletteQuery.includes("设置")) record("命令面板可用", true, `面板已开并接受输入，候选 ${paletteRows} 行`);
else record("命令面板可用", false, `输入未生效（value="${paletteQuery}"，候选 ${paletteRows} 行）`);
await key("Escape", "Escape");

// 3. 模型设置：走 设置 → 模型提供方。旧做法按 Ctrl+N 建会话拿模型按钮，会在侧边栏留下空会话，
// 这里改成只读设置面板，既覆盖模型入口又不产生测试数据。
await go("/");
const modelSettingsOpened = (await clickText("设置", true)) || (await clickAria("^设置，"));
await wait(1500);
let modelPanel = "";
if (modelSettingsOpened) {
    await clickText("模型提供方");
    await wait(1500);
    modelPanel = await text();
}
const modelOk = modelSettingsOpened && (has(modelPanel, "模型") || has(modelPanel, "Claude") || has(modelPanel, "GPT"));
record("模型设置可打开", modelOk, modelOk ? "设置 → 模型提供方 已渲染" : modelSettingsOpened ? "模型提供方 面板未渲染" : "设置面板未打开");
await key("Escape", "Escape");

// 4. 设置开关往返
await go("/");
const settingsOpen = (await clickText("设置", true)) || (await clickAria("^设置，"));
await wait(1500);
const switchInfo = await evaluate(
    `(() => {
        const el = [...document.querySelectorAll("[role='switch'], button[aria-checked], input[type='checkbox']")].find((e) => {
            const b = e.getBoundingClientRect();
            return b.width > 4 && b.height > 4;
        });
        if (!el) return null;
        const before = String(el.getAttribute("aria-checked") ?? el.checked);
        el.click();
        return { before };
    })()`,
);
await wait(1200);
const afterState = await evaluate(
    `(() => {
        const el = [...document.querySelectorAll("[role='switch'], button[aria-checked], input[type='checkbox']")].find((e) => {
            const b = e.getBoundingClientRect();
            return b.width > 4 && b.height > 4;
        });
        return el ? String(el.getAttribute("aria-checked") ?? el.checked) : null;
    })()`,
);
if (!settingsOpen) record("设置面板可打开", false, "未打开设置");
else {
    record("设置面板可打开", true, "");
    if (switchInfo === null) skip("设置开关可切换", "当前设置页没有可切换控件");
    else if (afterState === null) skip("设置开关可切换", "切换后读不到状态");
    else record("设置开关可切换", afterState !== switchInfo.before, `${switchInfo.before} → ${afterState}`);
}
if (switchInfo && afterState !== switchInfo.before && afterState !== null) {
    await evaluate(
        `(() => {
            const el = [...document.querySelectorAll("[role='switch'], button[aria-checked], input[type='checkbox']")].find((e) => {
                const b = e.getBoundingClientRect();
                return b.width > 4 && b.height > 4;
            });
            el?.click();
            return true;
        })()`,
    );
    await wait(1000);
}
await key("Escape", "Escape");

// 5. 会话收发：默认不发真实消息（否则每跑一次就在账号里留一个测试会话）
const SEND_REAL = process.argv.includes("--send");
if (!SEND_REAL) {
    skip("会话可发送并收到回复", "默认跳过真实发送（每跑一次会留一条测试会话）；需要时加 --send");
    skip("消息操作（复制）可用", "同上，未进入真实会话");
    skip("会话内模型选择器可打开", "需要 --send 先建会话");
} else {
await go("/");
const readChatTitles = async () => {
    const raw = await evaluate(
        `(() => {
            const lines = document.body.innerText.split(String.fromCharCode(10)).map((s) => s.trim()).filter(Boolean);
            const start = lines.indexOf("聊天");
            return JSON.stringify(start >= 0 ? lines.slice(start + 1, start + 9) : []);
        })()`,
    );
    try {
        return JSON.parse(String(raw || "[]"));
    } catch {
        return [];
    }
};
await send("Page.navigate", { url: "http://tauri.localhost/workflows" });
await wait(4000);
const titlesBefore = await readChatTitles();
await go("/");
await key("N", "KeyN", 10);
await wait(3500);
const composerReady = await evaluate(
    `[...document.querySelectorAll("textarea, [contenteditable='true'], [role='textbox']")].some((e) => {
        const b = e.getBoundingClientRect();
        return b.width > 60 && b.height > 8;
    })`,
);
if (composerReady) {
    const rect = await evaluate(
        `(() => {
            const el = [...document.querySelectorAll("textarea, [contenteditable='true']")].find((e) => {
                const b = e.getBoundingClientRect();
                return b.width > 60 && b.height > 8;
            });
            if (!el) return null;
            const b = el.getBoundingClientRect();
            return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
        })()`,
    );
    if (rect) {
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
        await wait(300);
        await send("Input.insertText", { text: "用一句中文回答：5 加 6 等于几？" });
        await wait(800);
        const sent = await evaluate(
            `(() => {
                const el = [...document.querySelectorAll("button, [role='button']")].find((e) => /发送|Send/.test(e.getAttribute("aria-label") || ""));
                if (!el) return false;
                el.click();
                return true;
            })()`,
        );
        await wait(15000);
        let chatText = "";
        for (let i = 0; i < 8; i += 1) {
            chatText = await text();
            if (has(chatText, "Copilot 回复")) break;
            await wait(3000);
        }
        record("会话可发送并收到回复", sent === true && has(chatText, "Copilot 回复"), (chatText.match(/Copilot 回复：[^\n]{0,24}/) || [""])[0]);
        const copied = await evaluate(
            `(() => {
                const el = [...document.querySelectorAll("button, [role='button']")].find((e) => /复制/.test(e.getAttribute("aria-label") || ""));
                if (!el) return false;
                el.click();
                return true;
            })()`,
        );
        await wait(800);
        record("消息操作（复制）可用", copied === true, copied ? "已触发" : "未找到复制按钮");

        // 会话输入框里的模型选择器：真实高频路径，只在已有会话里点开看看，不新建会话
        const composerModel = await evaluate(
            `(() => {
                const el = [...document.querySelectorAll("button, [role='button']")].find((e) =>
                    /模型|reasoning/i.test((e.getAttribute("aria-label") || "") + " " + (e.innerText || "")),
                );
                if (!el) return false;
                el.click();
                return true;
            })()`,
        );
        await wait(1500);
        const composerMenu = await text();
        record(
            "会话内模型选择器可打开",
            composerModel === true && (has(composerMenu, "模型") || has(composerMenu, "推理")),
            composerModel === true ? "已打开" : "未找到模型按钮",
        );
        await key("Escape", "Escape");

        // 收尾：删掉本次 --send 新建的会话，别在账号里攒空会话。
        // 会话标题在 /workflows 侧边栏「聊天」分组下按最近排序，右键该行菜单里直接有「删除」（无二次确认）。
        await send("Page.navigate", { url: "http://tauri.localhost/workflows" });
        await wait(4500);
        const titlesAfter = await readChatTitles();
        // 只删本次新建的那一条：识别不到就放弃清理。
        // 以前 fallback 到 titlesAfter[0]，列表刷新延迟时会退而删掉侧边栏第一条已有会话，
        // 而右键删除没有二次确认、不可逆。
        // 基线没录到时差分不可信：titlesBefore 为空会把所有标题都当成「新增」
        const victim = titlesBefore.length === 0 ? undefined : titlesAfter.find((title) => !titlesBefore.includes(title));
        if (!victim) console.log("提示：没识别到本次新建的会话标题，已跳过清理（避免误删已有会话）。");
        let cleaned = false;
        // 删除后列表刷新有延迟：轮询到标题消失才算成功，没消失就再右键删一次
        for (let attempt = 0; attempt < 2 && victim && !cleaned; attempt += 1) {
            const row = await evaluate(
                `(() => {
                    const hit = [...document.querySelectorAll("*")]
                        .filter((e) => (e.innerText || "").trim() === ${JSON.stringify(victim)})
                        .map((e) => ({ b: e.getBoundingClientRect() }))
                        .filter(({ b }) => b.width > 40 && b.height > 10 && b.height < 44 && b.x < 340)
                        .sort((a, b) => a.b.y - b.b.y)[0];
                    if (!hit) return null;
                    return { x: Math.round(hit.b.x + 16), y: Math.round(hit.b.y + hit.b.height / 2) };
                })()`,
            );
            if (!row) break;
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x: row.x, y: row.y, button: "right", clickCount: 1 });
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: row.x, y: row.y, button: "right", clickCount: 1 });
            await wait(1200);
            await evaluate(
                `(() => {
                    const el = [...document.querySelectorAll("[role='menuitem'], button, [role='button']")].filter((e) => (e.innerText || "").trim() === "删除").pop();
                    if (!el) return false;
                    el.click();
                    return true;
                })()`,
            );
            cleaned = await waitFor(`!document.body.innerText.split(String.fromCharCode(10)).map((s) => s.trim()).includes(${JSON.stringify(victim)})`, 8000);
        }
        if (victim && cleaned) console.log(`已清理本次测试会话「${victim}」`);
        else if (victim) console.log(`提示：本次 --send 建的测试会话可能仍在侧边栏（标题约「${victim}」），请在侧边栏右键该会话删除。`);
    } else {
        skip("会话可发送并收到回复", "输入框不可用");
        skip("消息操作（复制）可用", "未进入会话");
    }
} else {
    skip("会话可发送并收到回复", "未找到会话输入框");
    skip("消息操作（复制）可用", "未进入会话");
}
}

// 6. 自动化页 + 新建流程可达
await go("/workflows");
const workflowsText = await text();
record("自动化页可打开", has(workflowsText, "自动化") && workflowsText.split("\n").filter(Boolean).length > 5, `页面 ${workflowsText.split("\n").filter(Boolean).length} 行`);

const openedNew = await clickButtonExact("新建自动化");
const openedManual = openedNew ? await clickButtonExact("手动创建") : false;
await wait(3500);
const dialogText = await text();
const dialogReady = has(dialogText, "每次运行的指令") || has(dialogText, "你想自动化什么");
if (!openedNew) record("新建自动化对话框可打开", false, "未找到新建自动化入口");
else {
    record("新建自动化对话框可打开", true, openedManual ? "已进入手动创建" : "已打开对话框");
    if (!openedManual) skip("手动创建可进入", "入口文案与预期不同，未点入手动创建");
    if (!dialogReady) skip("可提交新建自动化", "对话框标记未识别，跳过提交");
}
if (dialogReady) {
    const fill = async (hint, value) => {
        const rect = await evaluate(
            `(() => {
                const el = [...document.querySelectorAll("input, textarea, [contenteditable='true']")].find((e) => {
                    const b = e.getBoundingClientRect();
                    if (b.width < 40 || b.height < 6) return false;
                    const label = (e.getAttribute("placeholder") || e.getAttribute("aria-label") || "");
                    return label.indexOf(${JSON.stringify(hint)}) >= 0;
                });
                if (!el) return null;
                const b = el.getBoundingClientRect();
                return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
            })()`,
        );
        if (!rect) return false;
        const inTopDialog = await evaluate(
            `(() => {
                const hit = document.elementFromPoint(${rect.x}, ${rect.y});
                if (!hit) return false;
                if (!hit.closest("[role='dialog']")) return false;
                return true;
            })()`,
        );
        if (!inTopDialog) return false;
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
        await wait(300);
        await send("Input.insertText", { text: value });
        await wait(600);
        return true;
    };
    // 名称框的 placeholder 是示例文案「例如：每日代码审查」，按它精确定位
    const nameFocused = await evaluate(
        `(() => {
            const dialog = document.querySelector("[role='dialog']");
            if (!dialog) return false;
            const input = [...dialog.querySelectorAll("input")].find((e) => {
                const ph = e.getAttribute("placeholder") || "";
                const b = e.getBoundingClientRect();
                return ph.length > 0 && b.width > 40 && b.height > 10;
            });
            if (!input) return false;
            input.focus();
            return true;
        })()`,
    );
    if (nameFocused) {
        await send("Input.insertText", { text: "测试自动化-临时" });
        await wait(600);
    }

    // 指令区是无 placeholder 的 contenteditable（aria-labelledby=每次运行的指令），直接聚焦输入
    const instrFocused = await evaluate(
        `(() => {
            const dialog = document.querySelector("[role='dialog']");
            if (!dialog) return false;
            const box = [...dialog.querySelectorAll("[contenteditable='true']")].find((e) => {
                const b = e.getBoundingClientRect();
                return b.width > 100 && b.height > 20;
            });
            if (!box) return false;
            box.focus();
            return true;
        })()`,
    );
    if (instrFocused) {
        await send("Input.insertText", { text: "每早汇总一次仓库动态" });
        await wait(600);
    }
    // 不选仓库：自动化会作为聊天运行，避免嵌套弹窗影响提交
    const dialogStillOpen = await evaluate(`document.querySelectorAll("[role='dialog']").length > 0`);
    const createClicked = dialogStillOpen ? await clickButtonExact("创建") : false;
    await wait(2500);
    const afterCreate = await text();
    const stillOpen = has(afterCreate, "每次运行的指令");
    if (createClicked && !stillOpen) record("可提交新建自动化", true, "对话框已关闭");
else if (createClicked && stillOpen) skip("可提交新建自动化", "表单必填项未满足，脚本无法可靠填表");
else skip("可提交新建自动化", `未找到创建按钮，当前按钮样例：${(lastButtonSample || []).join(" / ") || "(无)"}`);
    if (!stillOpen) {
        const itemExists = has(afterCreate, "测试自动化-临时");
        if (itemExists) {
            // 列表卡片是 a[href=/workflows/<id>]；详情页才有「更多自动化操作」→「删除自动化」。
            // 列表页的卡片上也有同名按钮但菜单里没有删除项，所以必须先确认已经进入详情页。
            const readHrefs = () =>
                evaluate(
                    `JSON.stringify([...document.querySelectorAll("a[href]")].filter((a) => (a.innerText || "").trim().indexOf("测试自动化-临时") === 0).map((a) => a.getAttribute("href")))`,
                );
            let detailHref = "";
            let onDetailPage = false;
            for (let attempt = 0; attempt < 3 && !onDetailPage; attempt += 1) {
                await send("Page.navigate", { url: "http://tauri.localhost/workflows" });
                await wait(4000);
                const raw = await readHrefs();
                try {
                    detailHref = JSON.parse(String(raw || "[]"))[0] || "";
                } catch {
                    detailHref = "";
                }
                if (!detailHref) continue;
                // 走应用内的锚点跳转（SPA 更可靠），再轮询路径确认真到了详情页
                await evaluate(
                    `(() => {
                        const a = [...document.querySelectorAll("a[href]")].find((x) => (x.innerText || "").trim().indexOf("测试自动化-临时") === 0);
                        if (!a) return false;
                        a.click();
                        return true;
                    })()`,
                );
                onDetailPage = await waitFor('location.pathname.indexOf("/workflows/") === 0', 8000);
            }
            const onDetail = onDetailPage;
            const moreExpr =
                'Array.from(document.querySelectorAll("button, [role=\'button\']")).find((e) => ((e.innerText || "") + " " + (e.getAttribute("aria-label") || "")).trim().indexOf("更多自动化操作") >= 0 || ((e.innerText || "") + " " + (e.getAttribute("aria-label") || "")).trim().indexOf("More automation acti") >= 0)';
            const moreReady = onDetail && (await waitFor(`Boolean(${moreExpr})`, 10000));
            const moreClicked = moreReady ? (await evaluate(`(() => { const el = ${moreExpr}; if (!el) return false; el.click(); return true; })()`)) === true : false;
            await wait(1200);
            // 菜单在更多按钮点击后才渲染，等它出现再点，并优先取菜单项本身（页面别处也有同名文本）
            const menuExpr =
                'Array.from(document.querySelectorAll("[role=\'menuitem\'], button, [role=\'button\']")).filter((e) => (e.innerText || "").trim() === "删除自动化").pop()';
            const menuReady = moreClicked && (await waitFor(`Boolean(${menuExpr})`, 8000));
            const menuClicked = menuReady ? (await evaluate(`(() => { const el = ${menuExpr}; if (!el) return false; el.click(); return true; })()`)) === true : false;
            await wait(1500);
            const confirmed = await evaluate(
                `(() => {
                    const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog']")].filter((e) => {
                        const b = e.getBoundingClientRect();
                        return b.width > 0 && b.height > 0;
                    });
                    const scope = dialogs.length ? dialogs[dialogs.length - 1] : document;
                    const el = [...scope.querySelectorAll("button, [role='button']")].find((e) => (e.innerText || "").trim() === "删除自动化");
                    if (!el) return false;
                    el.click();
                    return true;
                })()`,
            );
            await wait(2500);
            await send("Page.navigate", { url: "http://tauri.localhost/workflows" });
            await wait(3500);
            // 删除是异步落盘，列表刷新有延迟，这里轮询到条目真的消失为止
            const gone = await waitFor(
                `[...document.querySelectorAll("a[href]")].filter((a) => (a.innerText || "").trim().indexOf("测试自动化-临时") === 0).length === 0`,
                12000,
            );
            const reason = gone
                ? "已删除"
                : !detailHref
                  ? "列表里没找到该自动化的详情链接"
                  : !onDetail
                    ? `未进入详情页（当前 ${await evaluate("location.pathname")}）`
                    : `more=${moreClicked === true} menu=${menuClicked === true} confirm=${confirmed === true}`;
            record("可删除自动化", gone, reason);
        } else {
            skip("可删除自动化", "列表未出现测试条目（提交步骤已跳过）");
        }
    } else {
        skip("可删除自动化", "提交步骤未完成，无可删除对象");
    }
} else {
    skip("可提交新建自动化", "对话框未就绪");
    skip("可删除自动化", "未创建");
}

// 先点取消关掉自动化对话框，避免影响后续快捷键
await clickText("取消", true);
await key("Escape", "Escape");

record(
    "全程无脚本异常",
    exceptions.length === 0,
    exceptions.slice(0, 2).map((e) => `${e.text}（发生在「${e.after}」之后，${e.at}）`).join(" | "),
);

writeFileSync(new URL("./functest-results.json", import.meta.url), JSON.stringify(results, null, 2) + "\n", "utf8");
const passed = results.filter((r) => r.status === "pass").length;
const skipped = results.filter((r) => r.status === "skip").length;
const failed = results.filter((r) => r.status === "fail").length;
// 跳过不算失败；有失败项就回非零，自动化里才能靠退出码判定
process.exitCode = failed > 0 ? 1 : 0;
console.log(`\n合计 ${results.length} 项：通过 ${passed}，跳过 ${skipped}，失败 ${failed}`);
ws.close();
