// GitHub Copilot 桌面端中文补丁 · 注入器
// 作者：wusudewu
//
// 事件驱动：连浏览器级调试端点，用 Target.setAutoAttach 让 WebView2 在页面创建时
// 主动上报（新窗口、页面重建都会触发），不再每 2 秒轮询 /json/list；
// 词表用目录监听（fs.watch）触发热重载，漏译由页面通过 Runtime.addBinding 反向推送。
// 稳态下这个进程只挂着一条 WebSocket，不做任何周期性工作。

import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, utimesSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cdpHost } from "./cdp-port.mjs";

// 注入脚本的行为一变就要加一：VERSION 是词表指纹的一部分，页面靠它判断要不要换装
const SOURCE_VERSION = 26;

const here = dirname(fileURLToPath(import.meta.url));
const logPath = join(here, "inject.log");
const missesPath = join(here, "misses.json");
const lockPath = join(here, "inject.lock");
const statePath = join(here, "inject.state.json");
const translationsPath = join(here, "translations.json");

const MAX_LOG_BYTES = 512 * 1024;
const RELOAD_DEBOUNCE_MS = 200;
const MISS_FLUSH_MS = 1000;
const RECONNECT_MS = 3000;
// 漏译推送是主路径，这个周期只是兜底：绑定装不上时还能把数组里的记录捞出来
const DRAIN_INTERVAL_MS = 5 * 60 * 1000;
const STATE_INTERVAL_MS = 30 * 1000;
// 5 分钟一条：既能把死亡时间钉到分钟级，也不至于把日志刷爆（512 KB 轮转后约两周才换一份）
const HEARTBEAT_LOG_MS = 5 * 60 * 1000;
// 页面按这个名字把漏译推回来（Runtime.addBinding 会在上下文里生成同名函数）
const MISS_BINDING = "__copilotZhMiss";

function rotateLog() {
    try {
        if (existsSync(logPath) && statSync(logPath).size > MAX_LOG_BYTES) {
            renameSync(logPath, logPath + ".1");
        }
    } catch {
        // 轮转失败不影响主流程
    }
}

// 日志时间统一走这一个格式：早退分支和主流程共用，避免一份日志里混着 UTC ISO 与本地时间
const stamp = () => new Date().toLocaleString("zh-CN", { hour12: false });

const log = (message) => {
    rotateLog();
    appendFileSync(logPath, `${stamp()} ${message}` + String.fromCharCode(10), "utf8");
};

// 单实例互斥：避免新旧实例并发写 misses.json 互相覆盖
// Windows 会回收 PID，光看进程存活可能把别人的进程当成本注入器，所以加心跳与 TTL 兜底：
// 存活实例每分钟刷新锁文件 mtime，超过 LOCK_TTL_MS 没刷新就视为陈旧锁。
// 心跳 60 秒一次，TTL 3 分钟（漏三拍）：比原来 10 分钟更快把冻结实例顶掉
const LOCK_TTL_MS = 3 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 60 * 1000;
const LOCK_TAKEOVER_SETTLE_MS = 150;

function lockIsFresh() {
    try {
        return Date.now() - statSync(lockPath).mtimeMs < LOCK_TTL_MS;
    } catch {
        return false;
    }
}

// 陈旧锁（进程已死、或超过 TTL 没续期）可以被接管，但接管也可能撞车：
// 两个实例同时判定过期时都会写锁，这里写完等一拍回读，只有最后一个写入者继续跑。
async function acquireLock() {
    try {
        writeFileSync(lockPath, String(process.pid), { flag: "wx" });
        return true;
    } catch {
        // 锁已存在，下面判断它还活着没有
    }
    let holderPid = 0;
    let holderAlive = false;
    try {
        holderPid = Number(readFileSync(lockPath, "utf8").trim());
        if (Number.isInteger(holderPid) && holderPid > 0 && lockIsFresh()) {
            process.kill(holderPid, 0);
            return false;
        }
        if (Number.isInteger(holderPid) && holderPid > 0) {
            try {
                process.kill(holderPid, 0);
                holderAlive = true;
            } catch {
                holderAlive = false;
            }
        }
    } catch {
        // 读不到内容：按陈旧锁处理
    }
    if (holderAlive) {
        log(`inject.lock 已过期但 PID ${holderPid} 仍活着：判定为事件循环冻结（心跳停了），本次接管；若它随后恢复，两条实例会各自维护自己的漏译集合，写盘是整份覆盖（.tmp + rename），后写者会把先写者的独有条目冲掉——丢失量取决于两边加载过的页面差集，不止几条`);
    }
    writeFileSync(lockPath, String(process.pid));
    await new Promise((resolve) => setTimeout(resolve, LOCK_TAKEOVER_SETTLE_MS));
    try {
        return Number(readFileSync(lockPath, "utf8").trim()) === process.pid;
    } catch {
        return false;
    }
}

if (!(await acquireLock())) {
    try {
        log("another injector instance is already running, exiting");
    } catch {
        // 日志写不了也要正常退出
    }
    process.exit(0);
}

const heartbeat = setInterval(() => {
    try {
        if (Number(readFileSync(lockPath, "utf8").trim()) !== process.pid) return;
        const now = new Date();
        utimesSync(lockPath, now, now);
    } catch {
        // 锁被外部删掉时不再续期
    }
}, LOCK_HEARTBEAT_MS);
heartbeat.unref();

const releaseLock = () => {
    clearInterval(heartbeat);
    try {
        if (Number(readFileSync(lockPath, "utf8").trim()) === process.pid) rmSync(lockPath, { force: true });
    } catch {
        // 忽略
    }
};
process.on("exit", releaseLock);


// 注入器依赖全局 WebSocket（Node 22 起提供）；版本太老会以「WebSocket is not defined」硬失败，
// 而计划任务直接吃 PATH 里的 node，没人看得到那条堆栈，所以在入口处先说清楚。
const nodeMajor = Number(String(process.versions.node).split(".")[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < 22) {
    log(`Node 版本过低（${process.versions.node}）：注入器需要 Node 22 或更高版本`);
    process.exit(1);
}

// 词表是让人手动补词条的文件，一个逗号敲错就会解析失败；
// 这里兜住异常并先写日志再退出，别让进程带着堆栈静默死掉。
function loadTranslations() {
    try {
        const parsed = JSON.parse(readFileSync(translationsPath, "utf8"));
        if (!parsed || typeof parsed.dict !== "object" || !Array.isArray(parsed.rules)) {
            throw new Error("缺少 dict 或 rules");
        }
        // 规则是手写正则：在这里编译一次，坏的那条会被点名，而不是让 buildSource 带堆栈炸掉
        parsed.rules.forEach((rule, index) => {
            if (!Array.isArray(rule) || typeof rule[0] !== "string") {
                throw new Error(`第 ${index + 1} 条规则格式不对，应为 [正则, 替换]`);
            }
            try {
                new RegExp(rule[0]);
            } catch {
                throw new Error(`第 ${index + 1} 条规则的正则无效：${rule[0]}`);
            }
        });
        return parsed;
    } catch (error) {
        log(`translations.json 解析失败: ${error.message}`);
        return null;
    }
}

let translations = loadTranslations();
let translationsRaw = "";
if (translations) {
    try {
        translationsRaw = readFileSync(translationsPath, "utf8");
    } catch {
        translationsRaw = "";
    }
}
if (!translations) {
    log("词表不可用，注入器退出；修好 translations.json 后重启计划任务 CopilotZhPatch 即可");
    process.exit(1);
}

function buildSource() {
    const { dict, rules, context = [], ignore = [] } = translations;

    const fingerprint = JSON.stringify({ dict, rules, context, ignore, SOURCE_VERSION });
    let hash = 5381;
    for (let i = 0; i < fingerprint.length; i += 1) hash = ((hash * 33) ^ fingerprint.charCodeAt(i)) >>> 0;

    return `(() => {
  const DICT = ${JSON.stringify(dict)};
  const RULES = ${JSON.stringify(rules)}.map(([re, rep]) => [new RegExp(re), rep]);
  const CONTEXT = ${JSON.stringify(context)};
  const IGNORE = new Set(${JSON.stringify(ignore)});
  const ATTRS = ["placeholder", "aria-label", "title", "alt"];
  const VERSION = "v${hash.toString(16)}";
  const PROTECTED = "pre, code, script, style, textarea, input, [contenteditable='true'], .monaco-editor, .cm-editor";
  const PROTECTED_ATTRS = "pre, code, script, style, .monaco-editor, .cm-editor";

  window.__copilotZhAuthor = "wusudewu";

  // 只在应用自己的页面里工作：登录/OAuth 这类外部页面不汉化，也不往漏译清单里塞无关文案
  if (location.hostname !== "tauri.localhost") return;

  // 同版本重复注入（注入器重启、WS 重连都会走 Runtime.evaluate 同 source）必须直接返回：
  // 一旦先拆 observer 再早退，页面就永久失去汉化，而且没有任何报错。
  if (window.__copilotZhVersion === VERSION) return;

  // 换了版本才拆旧 observer，否则每改一次词表就多一个常驻 observer 重复跑翻译。
  if (typeof window.__copilotZhTeardown === "function") {
    try {
      window.__copilotZhTeardown();
    } catch {
      // 旧版本拆卸失败不影响新版本接管
    }
  }

  window.__copilotZhVersion = VERSION;

  window.__copilotZhSeen = window.__copilotZhSeen ?? new Set();
  window.__copilotZhMisses = window.__copilotZhMisses ?? [];

  const MONTHS = { January: "1 月", February: "2 月", March: "3 月", April: "4 月", May: "5 月", June: "6 月", July: "7 月", August: "8 月", September: "9 月", October: "10 月", November: "11 月", December: "12 月" };
  const DATE_PATTERN = /(January|February|March|April|May|June|July|August|September|October|November|December) (\\d+), (\\d{4}),? at (\\d+):(\\d+) ([AP]M)/;

  const TIME_PATTERN = /(\\d{1,2}):(\\d{2})\\s*([AP]M)/;
  const DATE_PATTERN_G = new RegExp(DATE_PATTERN.source, "g");
  const TIME_PATTERN_G = new RegExp(TIME_PATTERN.source, "g");

  const localizeDate = (text) =>
    text
      .replace(DATE_PATTERN_G, (_, month, day, year, hour, minute, meridiem) => {
        let h = Number(hour);
        if (meridiem === "PM" && h < 12) h += 12;
        if (meridiem === "AM" && h === 12) h = 0;
        const pad = (n) => String(n).padStart(2, "0");
        return year + " 年 " + MONTHS[month] + " " + Number(day) + " 日 " + pad(h) + ":" + pad(Number(minute));
      })
      .replace(/\\.(\\s*[）)]?\\s*)$/, "$1");

  const localizeTime = (text) =>
    text.replace(TIME_PATTERN_G, (_, hour, minute, meridiem) => {
      let h = Number(hour);
      if (meridiem === "PM" && h < 12) h += 12;
      if (meridiem === "AM" && h === 12) h = 0;
      const pad = (n) => String(n).padStart(2, "0");
      return pad(h) + ":" + pad(Number(minute));
    });

  // 相对时间（"12 minutes ago, Started, show timestamp"）数值每分钟都在变，
  // 静态词表永远追不上，这里按模式生成中文，顺带让这类文本不再进漏译清单。
  const REL_UNITS = { second: "秒", minute: "分钟", hour: "小时", day: "天" };
  const REL_STATUS = {
    Started: "已开始",
    Sent: "已发送",
    "Response sent": "回复已发送",
    Completed: "已完成",
    Failed: "失败",
    Cancelled: "已取消",
    Running: "运行中",
    Queued: "排队中",
    Thinking: "思考中",
  };

  const localizeRelative = (text) =>
    text
      .replace(/^(\\d+) (second|minute|hour|day)s? ago, (.+), show timestamp$/i, (_, n, unit, status) => {
        const zh = REL_UNITS[unit.toLowerCase()] ?? unit;
        const st = REL_STATUS[status] ?? status;
        return n + " " + zh + "前，" + st + "，显示时间戳";
      })
      .replace(/^(\\d+) (second|minute|hour|day)s? ago$/i, (_, n, unit) => n + " " + (REL_UNITS[unit.toLowerCase()] ?? unit) + "前");

  const RELATIVE_PATTERN = /^\\d+ (second|minute|hour|day)s? ago/i;
  const DYNAMIC_TEXT = /^\\d+ (second|minute|hour|day)s? ago\\b|^\\d+% of \\d+[KMG]? context used|^\\d+ of \\d+/i;

  const contextFor = (text, el) => {
    if (!el || !el.tagName) return null;
    const tag = el.tagName.toUpperCase();
    const role = el.getAttribute ? el.getAttribute("role") : null;
    for (const rule of CONTEXT) {
      if (rule.en !== text) continue;
      if ((rule.tags || []).includes(tag)) return rule.zh;
      if (role && (rule.roles || []).includes(role)) return rule.zh;
    }
    return null;
  };

  const translate = (raw) => {
    const text = raw.trim();
    if (!text) return null;
    if (Object.hasOwn(DICT, text)) return localizeTime(localizeDate(DICT[text]));
    for (const [re, rep] of RULES) if (re.test(text)) return localizeTime(localizeDate(text.replace(re, rep)));
    return null;
  };

  const SHORTCUT_LIKE = /^(Ctrl|Alt|Shift|Control)( \+ [A-Za-z0-9\\[\\],.-]+)+$/;

  const looksLikeUiText = (text) => {
    if (SHORTCUT_LIKE.test(text)) return false;
    if (text.length < 3 || text.length > 400) return false;
    if (/[\\u4e00-\\u9fa5]/.test(text)) return false;
    if (!/[A-Za-z]{2}/.test(text)) return false;
    if (/^[\\d\\s.,:;%+/~-]+$/.test(text)) return false;
    if (/^[A-Z0-9_\\.-]+$/.test(text)) return false;
    if (/(https?:\\/\\/|\\\\|[A-Z]:\\\\|\\/[\\w.-]+\\/)/.test(text)) return false;
    if (/^[\\w.-]+@[\\w.-]+$/.test(text)) return false;
    return true;
  };

  // 正文区黑名单：聊天记录、工具输出、模型思考一律不落盘
  const TRANSCRIPT = "[role='log'], [data-message-id], [class*='message'], [class*='transcript'], [class*='prose'], [class*='markdown'], [data-testid*='message'], article";
  // 只记录"叶子控件"上的文本，避免把容器里的正文当作文案
  const RECORD_TAGS = new Set(["BUTTON", "A", "LABEL", "TH", "H1", "H2", "H3", "H4", "SUMMARY", "OPTION"]);
  const RECORD_ROLES = new Set(["button", "menuitem", "tab", "option", "link", "tooltip", "treeitem"]);

  const isTranscript = (el) => !!el && el.closest(TRANSCRIPT) !== null;

  const isLeafControl = (el) => {
    if (!el) return false;
    if (RECORD_TAGS.has(el.tagName)) return true;
    const role = el.getAttribute && el.getAttribute("role");
    return !!role && RECORD_ROLES.has(role);
  };

  const record = (text) => {
    if (IGNORE.has(text)) return;
    if (DYNAMIC_TEXT.test(text)) return;
    if (!looksLikeUiText(text)) return;
    if (window.__copilotZhSeen.has(text)) return;
    window.__copilotZhSeen.add(text);
    if (window.__copilotZhMisses.length < 4000) window.__copilotZhMisses.push(text);
    // 注入器用 Runtime.addBinding 挂了这个全局函数，有就当场推回去；
    // 没有（绑定还没装上）就留在数组里，等下一次 drain 兜底捞。
    if (typeof window.__copilotZhMiss === "function") {
      try {
        window.__copilotZhMiss(text);
      } catch {
        // 绑定失效时静默，drain 兜底
      }
    }
  };

  window.__copilotZhDrain = () => {
    const out = window.__copilotZhMisses.slice();
    window.__copilotZhMisses.length = 0;
    return out;
  };

  const isProtected = (node) => {
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return !!el && el.closest(PROTECTED) !== null;
  };

  const isProtectedForAttrs = (el) => !!el && el.closest(PROTECTED_ATTRS) !== null;

  const applyText = (node) => {
    window.__copilotZhApplyCount = (window.__copilotZhApplyCount ?? 0) + 1;
    if (isProtected(node)) return;
    const original = node.nodeValue;
    // 日期/时间兜底只在真命中时才走替换：每个变更节点都无条件跑两组 g 正则，在流式输出的消息区是纯开销
    const contextZh = contextFor(original.trim(), node.parentElement);
    // 语境规则的译文也要过一遍日期/时间本地化，否则命中语境时日期不会转成中文习惯
    let out = contextZh === null ? translate(original) : localizeTime(localizeDate(contextZh));
    if (
        out === null &&
        (DATE_PATTERN.test(original) || TIME_PATTERN.test(original) || RELATIVE_PATTERN.test(original))
    ) {
        const localized = localizeRelative(localizeTime(localizeDate(original)));
        if (localized !== original) out = localized;
    }
    if (out === null) {
      const parent = node.parentElement;
      if (!isTranscript(parent) && isLeafControl(parent)) record(original.trim());
      return;
    }
    const lead = original.match(/^\\s*/)[0];
    const trail = original.match(/\\s*$/)[0];
    const next = lead + out + trail;
    if (next !== original) node.nodeValue = next;
  };

  const applyAttrs = (el) => {
    if (isProtectedForAttrs(el)) return;
    for (const name of ATTRS) {
      const value = el.getAttribute(name);
      if (!value) continue;
      let out = translate(value);
    if (out === null) {
        const localized = localizeRelative(localizeTime(localizeDate(value)));
        if (localized !== value) out = localized;
    }
      if (out !== null) {
        if (out !== value) el.setAttribute(name, out);
      } else if (!isTranscript(el) && (isLeafControl(el) || name === "placeholder" || name === "aria-label" || name === "title")) {
        record(value.trim());
      }
    }
  };

  const walk = (root) => {
    if (root.nodeType === Node.ELEMENT_NODE) applyAttrs(root);
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (const n of nodes) {
      if (n.nodeType === Node.TEXT_NODE) applyText(n);
      else applyAttrs(n);
    }
  };

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") { applyText(record.target); continue; }
      if (record.type === "attributes") { applyAttrs(record.target); continue; }
      for (const node of record.addedNodes) {
        if (node.nodeType === Node.TEXT_NODE) applyText(node);
        else if (node.nodeType === Node.ELEMENT_NODE) walk(node);
      }
    }
  });

  const start = () => {
    walk(document.body);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });
  };

  window.__copilotZhTeardown = () => {
    observer.disconnect();
    window.__copilotZhTeardown = null;
  };

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();`;
}

let source = buildSource();

// 应用没启动时 fetch 会立刻被拒，之前每 2 秒刷一条日志；
// 这里把「连不上调试端口」单独标成 offline，交给上层按状态变化记日志。
class OfflineError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchBrowserUrl() {
    // 端口文件缺失与应用开着但连不上是两种故障，分开说清楚，排障时不用猜
    let host;
    try {
        host = cdpHost();
    } catch {
        throw new OfflineError("DevToolsActivePort 不存在（应用没启动过，或 WebView2 调试策略未生效）");
    }
    let reply;
    try {
        reply = await fetch(`http://${host}/json/version`, { signal: AbortSignal.timeout(3000) });
    } catch (error) {
        const cause = error?.cause?.code ?? error?.message ?? "fetch failed";
        throw new OfflineError(`${cause}（端口 ${host} 在但连不上，应用可能已退出或正在启动）`);
    }
    if (!reply.ok) throw new OfflineError(`端口 ${host} 返回 HTTP ${reply.status}，应用可能正在启动`);
    const body = await reply.json();
    if (!body?.webSocketDebuggerUrl) throw new OfflineError(`端口 ${host} 没有 webSocketDebuggerUrl，可能不是 WebView2 的调试端点`);
    return body.webSocketDebuggerUrl;
}

// 一条连接同时管「浏览器级事件」和「每个页面一个 session」，
// 会话级的注册（addScriptToEvaluateOnNewDocument）随这条 WS 存活，所以它必须一直开着。
function connect(url, requestTimeoutMs = 8000) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        let nextId = 0;
        const pending = new Map();
        const listeners = new Map();
        let finishClosed;
        const closed = new Promise((done) => (finishClosed = done));

        const settleAll = (reason) => {
            for (const [id, finish] of pending) {
                pending.delete(id);
                finish({ error: reason });
            }
        };

        ws.onopen = () =>
            resolve({
                ws,
                closed,
                on: (method, fn) => listeners.set(method, fn),
                close: () => {
                    try {
                        ws.close();
                    } catch {
                        // 已经断了
                    }
                },
                send: (method, params = {}, sessionId, timeoutMs = requestTimeoutMs) =>
                    new Promise((done) => {
                        const id = ++nextId;
                        const timer = setTimeout(() => {
                            if (!pending.has(id)) return;
                            pending.delete(id);
                            done({ error: "timeout after " + timeoutMs + "ms" });
                        }, timeoutMs);
                        pending.set(id, (reply) => {
                            clearTimeout(timer);
                            done(reply);
                        });
                        try {
                            ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
                        } catch (error) {
                            clearTimeout(timer);
                            pending.delete(id);
                            done({ error: "send failed: " + String(error?.message ?? error) });
                        }
                    }),
            });
        ws.onerror = (event) => {
            settleAll("ws-error: " + String(event?.message ?? event));
            finishClosed("error");
            reject(new Error(String(event?.message ?? event)));
        };
        ws.onclose = () => {
            settleAll("ws-closed");
            finishClosed("closed");
        };
        ws.onmessage = (event) => {
            const message = JSON.parse(event.data);
            if (message.id !== undefined) {
                const finish = pending.get(message.id);
                if (finish) {
                    pending.delete(message.id);
                    finish(message);
                }
                return;
            }
            const handler = listeners.get(message.method);
            if (!handler) return;
            try {
                handler(message.params, message.sessionId);
            } catch (error) {
                log(`${message.method} 事件处理失败: ${error.message}`);
            }
        };
    });
}

let browser = null;
const sessions = new Map();
let stopping = false;
let stoppingReason = "exit";

async function sendStrict(client, method, params = {}, sessionId = null, timeoutMs = 30000) {
    const reply = await client.send(method, params, sessionId, timeoutMs);
    if (reply?.error) throw new Error(`${method}: ${reply.error}`);
    return reply;
}

function loadMisses() {
    if (!existsSync(missesPath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(missesPath, "utf8"));
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        log(`misses.json 解析失败，已备份为 misses.json.broken: ${error.message}`);
        try {
            rmSync(missesPath + ".broken", { force: true });
            renameSync(missesPath, missesPath + ".broken");
        } catch {
            // 备份失败也不影响继续
        }
        return [];
    }
}

// 词表已经收录的字符串不该继续留在 misses 里，加载时清掉，避免 report.mjs 反复把它们当漏译
const recorded = loadMisses();
const ignored = new Set(translations.ignore ?? []);
// 已翻译（进了 dict）或已决定不译（进了 ignore）的字符串都从漏译清单里退场，
// 否则这两类条目会永久躺在 misses.json 里冒充待办。
// 相对时间、上下文占比这类文本由页面脚本按模式生成，天然无法进静态词表，
// 采集端已经不再记录，历史残留也在这里一并清掉。
const DYNAMIC_ITEM = /^\d+ (second|minute|hour|day)s? ago\b|^\d+% of \d+[KMG]? context used|^\d+ of \d+/i;
const ruleRegexes = (translations.rules ?? []).map(([re]) => new RegExp(re));
const coveredByRule = (item) => ruleRegexes.some((re) => re.test(item));
const known = new Set(
    recorded.filter(
        (item) =>
            typeof item === "string" &&
            !Object.hasOwn(translations.dict, item) &&
            !ignored.has(item) &&
            !coveredByRule(item) &&
            !DYNAMIC_ITEM.test(item),
    ),
);
if (known.size !== recorded.length) {
    writeFileSync(missesPath + ".tmp", JSON.stringify([...known].sort(), null, 2) + "\n", "utf8");
    renameSync(missesPath + ".tmp", missesPath);
}

// 页面会把同一批漏译分很多次推回来，攒一下再落盘，别让 misses.json 变成高频写文件
let missDirty = false;
let missAdded = 0;
let missFlushTimer = null;

function flushMisses() {
    if (missFlushTimer) {
        clearTimeout(missFlushTimer);
        missFlushTimer = null;
    }
    if (!missDirty) return;
    missDirty = false;
    try {
        writeFileSync(missesPath + ".tmp", JSON.stringify([...known].sort(), null, 2) + "\n", "utf8");
        renameSync(missesPath + ".tmp", missesPath);
        log(`recorded ${missAdded} untranslated strings (total ${known.size})`);
    } catch (error) {
        log(`misses.json 写入失败: ${error.message}`);
    }
    missAdded = 0;
}

function recordMisses(items) {
    let added = 0;
    for (const item of items) {
        if (typeof item !== "string" || !item) continue;
        if (known.has(item) || Object.hasOwn(translations.dict, item)) continue;
        known.add(item);
        added += 1;
    }
    if (!added) return;
    missAdded += added;
    missDirty = true;
    if (missFlushTimer) return;
    missFlushTimer = setTimeout(flushMisses, MISS_FLUSH_MS);
    missFlushTimer.unref?.();
}

async function drainSession(sessionId) {
    if (!browser) return;
    try {
        const reply = await sendStrict(
            browser,
            "Runtime.evaluate",
            { expression: "typeof window.__copilotZhDrain === 'function' ? window.__copilotZhDrain() : []", returnByValue: true },
            sessionId,
        );
        const items = reply?.result?.result?.value;
        if (Array.isArray(items) && items.length) recordMisses(items);
    } catch (error) {
        log(`漏译采集失败: ${error.message}`);
    }
}

async function drainAll() {
    for (const sessionId of [...sessions.keys()]) await drainSession(sessionId);
}

// 附加一个页面：注册「每个新文档都先跑一遍脚本」，再给当前文档补一次。
async function installSession(sessionId, url) {
    const client = browser;
    if (!client) return;
    const label = url || "about:blank";
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
            await sendStrict(client, "Page.enable", {}, sessionId);
            await sendStrict(client, "Runtime.enable", {}, sessionId);
            try {
                await sendStrict(client, "Runtime.addBinding", { name: MISS_BINDING }, sessionId);
            } catch (error) {
                log(`漏译推送绑定失败，改用周期采集: ${error.message}`);
            }
            const added = await sendStrict(client, "Page.addScriptToEvaluateOnNewDocument", { source }, sessionId);
            const session = { url: label, scriptId: added?.result?.identifier ?? null };
            sessions.set(sessionId, session);
            // 已存在的文档不会被新注册覆盖，得当场求值一次；
            // 刚创建、上下文还没起来的文档交给上面的注册，求值失败属正常。
            for (let evaluateAttempt = 1; evaluateAttempt <= 3; evaluateAttempt += 1) {
                try {
                    const reply = await sendStrict(client, "Runtime.evaluate", { expression: source, returnByValue: true }, sessionId);
                    if (reply?.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.text ?? "evaluate failed");
                    break;
                } catch (error) {
                    if (evaluateAttempt === 3) log(`注入求值失败，等下次文档加载再汉化: ${error.message}`);
                    else await sleep(300);
                }
            }
            await drainSession(sessionId);
            log(`injected into ${label}`);
            return;
        } catch (error) {
            sessions.delete(sessionId);
            if (attempt === 2) {
                log(`attach failed for ${label}: ${error.message}`);
                try {
                    client.send("Target.detachFromTarget", { sessionId });
                } catch {
                    // 连接已经断了
                }
            } else {
                await sleep(500);
            }
        }
    }
}

// 补词条时不必再重启计划任务：文件一变就重建脚本并推回所有已附加的页面
async function reloadTranslations(raw) {
    const next = loadTranslations();
    if (!next) return;
    translations = next;
    translationsRaw = raw;
    source = buildSource();

    // 热重载补了词条（或把词条加进 ignore）时，misses 里对应条目要当场退场，
    // 否则 report.mjs 还会把它当待办展示到下次重启。
    const freshIgnore = new Set(next.ignore ?? []);
    const freshRules = (next.rules ?? []).map(([re]) => new RegExp(re));
    const stale = [...known].filter(
        (item) => Object.hasOwn(next.dict, item) || freshIgnore.has(item) || freshRules.some((re) => re.test(item)) || DYNAMIC_ITEM.test(item),
    );
    if (stale.length) {
        for (const item of stale) known.delete(item);
        writeFileSync(missesPath + ".tmp", JSON.stringify([...known].sort(), null, 2) + String.fromCharCode(10), "utf8");
        renameSync(missesPath + ".tmp", missesPath);
        log(`词表更新后清理 ${stale.length} 条漏译记录（剩余 ${known.size}）`);
    }

    const client = browser;
    let reinjected = 0;
    for (const [sessionId, session] of [...sessions]) {
        if (!client) break;
        try {
            // 页面刷新会重放历史注册脚本，旧 identifier 必须摘掉，只留最新一份
            if (session.scriptId) {
                await sendStrict(client, "Page.removeScriptToEvaluateOnNewDocument", { identifier: session.scriptId }, sessionId);
                session.scriptId = null;
            }
            const added = await sendStrict(client, "Page.addScriptToEvaluateOnNewDocument", { source }, sessionId);
            session.scriptId = added?.result?.identifier ?? null;
            await sendStrict(client, "Runtime.evaluate", { expression: source, returnByValue: true }, sessionId);
            reinjected += 1;
        } catch (error) {
            log(`词表更新后重新注入失败（${session.url}）: ${error.message}，尝试重新附加`);
            // 别直接丢会话：丢了这页会一直停在旧词表，直到重启应用
            sessions.delete(sessionId);
            try {
                await installSession(sessionId, session.url);
            } catch (again) {
                log(`重新附加仍然失败（${session.url}）: ${again.message}，该页等下次重附再汉化`);
            }
        }
    }
    log(`词表已重新加载，重新注入 ${reinjected} 个页面`);
}

// 目录监听比 fs.watch 单文件稳：编辑器常见的「写临时文件再改名」不会把监听目标换掉。
// 只看内容：格式化回写、换行风格变化都不触发重载。
function watchTranslations() {
    let timer = null;
    const check = () => {
        let raw;
        try {
            raw = readFileSync(translationsPath, "utf8");
        } catch {
            return;
        }
        if (raw === translationsRaw) return;
        translationsRaw = raw;
        reloadTranslations(raw);
    };
    const watcher = watch(here, { persistent: true }, (eventType, filename) => {
        if (filename && filename !== "translations.json") return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            check();
        }, RELOAD_DEBOUNCE_MS);
    });
    watcher.on("error", (error) => log(`词表监听失效，热重载不可用: ${error.message}`));
    return watcher;
}

// 未捕获异常先记日志继续跑：单次抖动不该把整天的汉化弄没。
// 但如果是 5 分钟内反复崩（说明主循环已经半死），就退出交计划任务重启，别静默失活。
const crashTimes = [];
const CRASH_WINDOW_MS = 5 * 60 * 1000;
const CRASH_LIMIT = 3;

const onCrash = (kind, error) => {
    const now = Date.now();
    crashTimes.push(now);
    while (crashTimes.length && now - crashTimes[0] > CRASH_WINDOW_MS) crashTimes.shift();
    log(`${kind}: ${error?.message ?? error}（5 分钟内第 ${crashTimes.length} 次）`);
    if (crashTimes.length >= CRASH_LIMIT) {
        log(`连续 ${CRASH_LIMIT} 次未捕获异常，退出等待计划任务重启`);
        markStopped(`crash:${kind}`);
        setTimeout(() => process.exit(70), 500);
    }
};

process.on("uncaughtException", (error) => onCrash("uncaught", error));
process.on("unhandledRejection", (error) => onCrash("unhandled", error));

// 上一实例是否留下停止记录：能区分「正常停」和「崩溃/被强杀」
let previousRun = null;
try {
    previousRun = JSON.parse(readFileSync(statePath, "utf8").replace(/^﻿/, ""));
} catch {
    previousRun = null;
}

log(`injector started (PID ${process.pid})`);
if (previousRun && Number(previousRun.pid) !== process.pid) {
    if (previousRun.stoppedAt) {
        log(`上一实例 PID ${previousRun.pid} 正常停止（${previousRun.stoppedAt}，原因 ${previousRun.reason ?? "未记录"}）`);
    } else if (previousRun.updatedAt) {
        const gap = Math.round((Date.now() - Date.parse(previousRun.updatedAt)) / 1000);
        const gapHint = gap > 3600 ? "；间隔超过 1 小时，通常是随系统关机/重启结束，而不是崩溃" : "";
        log(`上一实例 PID ${previousRun.pid} 无停止记录，最后心跳 ${previousRun.updatedAt}（约 ${gap}s 前，可能是崩溃或被外部结束${gapHint}）`);
    }
}

// 状态文件：被外部强杀（Stop-Process -Force、停止计划任务）时进程来不及写日志，
// 但会留下最后一次心跳，status 就能看出「上次运行到什么时候」。
const startedAt = new Date().toISOString();

let stoppedWritten = false;
// 正常退出（含信号）时补一条停止记录，下次启动就能区分「正常停」与「崩溃」
const markStopped = (reason) => {
    if (stoppedWritten) return;
    stoppedWritten = true;
    try {
        writeFileSync(
            statePath,
            JSON.stringify(
                { pid: process.pid, startedAt, updatedAt: new Date().toISOString(), pages: 0, stoppedAt: new Date().toISOString(), reason },
                null,
                2,
            ) + String.fromCharCode(10),
            "utf8",
        );
    } catch {
        // 写不了就算了，不影响退出
    }
};
process.on("exit", () => {
    flushMisses();
    if (!process.exitCode) markStopped(stoppingReason);
});

const writeState = () => {
    if (stoppedWritten) return;
    try {
        writeFileSync(
            statePath,
            JSON.stringify({ pid: process.pid, startedAt, updatedAt: new Date().toISOString(), pages: sessions.size }, null, 2) + String.fromCharCode(10),
            "utf8",
        );
    } catch {
        // 状态文件写不了不影响注入
    }
};

// 能捕获的停止信号记一笔，排障时用来区分「主动停」和「被强杀」
// SIGHUP 在 Windows 上就是控制台窗口被关闭：以前没接这个信号，进程会以 0xC000013A
// 直接消失且不留任何记录，只剩下「上一实例无停止记录」这种事后推断。
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) {
    process.on(signal, () => {
        stopping = true;
        stoppingReason = `signal:${signal}`;
        log(`收到停止信号 ${signal}，退出`);
        markStopped(stoppingReason);
        process.exit(0);
    });
}

let offlineSince = 0;
let offlineReason = "";
let lastOfflineLog = 0;
let lastError = null;
let policyHinted = false;
const OFFLINE_RELOG_MS = 10 * 60 * 1000;
const OFFLINE_HINT_MS = 10 * 60 * 1000;

// 浏览器级事件订阅：页面目标一创建就自动附加，不再靠轮询发现新页面。
// WebView2 的 build 差异会让 filter 参数不一定认，认不出就退化成附加全部目标（我们只处理 page）。
async function autoAttach(client) {
    const base = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
    try {
        await sendStrict(client, "Target.setAutoAttach", { ...base, filter: [{ type: "page", exclude: false }, { exclude: true }] }, null, 15000);
    } catch {
        await sendStrict(client, "Target.setAutoAttach", base, null, 15000);
    }
}

async function attachBrowser() {
    const wsUrl = await fetchBrowserUrl();
    const client = await connect(wsUrl);
    client.on("Target.attachedToTarget", (params) => {
        if (params?.targetInfo?.type !== "page") return;
        if (sessions.has(params.sessionId)) return;
        installSession(params.sessionId, params.targetInfo.url).catch((error) => log(`attach failed: ${error.message}`));
    });
    client.on("Target.detachedFromTarget", (params) => {
        const session = sessions.get(params?.sessionId);
        if (!session) return;
        sessions.delete(params.sessionId);
        log(`页面已断开（${session.url}），剩余 ${sessions.size} 个`);
    });
    client.on("Runtime.bindingCalled", (params) => {
        if (params?.name !== MISS_BINDING || typeof params.payload !== "string") return;
        recordMisses([params.payload]);
    });
    browser = client;
    await autoAttach(client);
    return client;
}

// 兜底采集与状态心跳：都在秒级以上，稳态下几乎不占 CPU
setInterval(() => drainAll().catch((error) => log(`周期采集失败: ${error.message}`)), DRAIN_INTERVAL_MS).unref();
setInterval(writeState, STATE_INTERVAL_MS).unref();
// 外部强杀（TerminateProcess）进程感知不到，日志只会在下次启动时补一句「上一实例无停止记录」。
// 定期留一条存活行，至少把「什么时候死的」钉进日志，而不是只剩心跳文件的推断。
setInterval(() => log(`运行中：已附加 ${sessions.size} 个页面（PID ${process.pid}）`), HEARTBEAT_LOG_MS).unref();
writeState();
watchTranslations();

for (;;) {
    try {
        const client = await attachBrowser();
        if (offlineSince) {
            log(`应用已就绪，停止等待（离线 ${Math.round((Date.now() - offlineSince) / 1000)}s）`);
            offlineSince = 0;
            offlineReason = "";
            // 复位：下次再掉线时「策略可能失效」的提示还要能给出来
            policyHinted = false;
        }
        if (lastError) {
            log(`上一类错误已消失，恢复正常（${lastError.message}，持续 ${Math.round((Date.now() - lastError.since) / 1000)}s）`);
            lastError = null;
        }
        await client.closed;
        if (stopping) break;
        browser = null;
        sessions.clear();
        log("调试连接断开，等待应用重启");
    } catch (error) {
        if (error instanceof OfflineError) {
            // 应用未运行是常态，只在进入离线态时记一条，之后每 10 分钟提醒一次
            const now = Date.now();
            if (!offlineSince) offlineSince = now;
            if (offlineReason !== error.message) offlineReason = error.message;
            if (!lastOfflineLog || now - lastOfflineLog > OFFLINE_RELOG_MS) {
                log(`等待应用启动（调试端口不可用：${offlineReason}）`);
                lastOfflineLog = now;
            }
            // 端口持续缺失多半是策略被删或被组策略覆盖，而不是应用没开：给一句该看哪儿的话
            if (!policyHinted && now - offlineSince > OFFLINE_HINT_MS) {
                policyHinted = true;
                log("调试端口持续不可用：如果应用其实开着，就是 WebView2 调试策略失效（运行「查看状态.cmd」可确认）；回答语言那一层不依赖端口，仍然生效");
            }
        } else {
            // 非离线类故障同样节流：同类错误首条必记，之后每 10 分钟提醒一次，换了错误类型立刻记一条
            const now = Date.now();
            const message = String(error.message ?? error);
            if (!lastError || lastError.message !== message) {
                lastError = { message, since: now, lastLog: now };
                log(`连接失败: ${message}`);
            } else if (now - lastError.lastLog > OFFLINE_RELOG_MS) {
                lastError.lastLog = now;
                log(`连接失败: ${message}（持续 ${Math.round((now - lastError.since) / 1000)}s）`);
            }
        }
        browser = null;
        sessions.clear();
    }
    await sleep(RECONNECT_MS);
}
