// GitHub Copilot 桌面端中文补丁 · 调试端口解析
// 作者：wusudewu
//
// WebView2 策略让应用用随机端口开放 CDP（--remote-debugging-port=0），
// 实际端口写在 WebView2 用户数据目录的 DevToolsActivePort 文件第一行。
// 测试与工具脚本统一从这里取端口。

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const portFile = join(
    process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
    "com.github.githubapp",
    "EBWebView",
    "DevToolsActivePort",
);

export function cdpHost() {
    if (process.env.ZH_PATCH_CDP_PORT) return `127.0.0.1:${process.env.ZH_PATCH_CDP_PORT}`;
    try {
        const [port] = readFileSync(portFile, "utf8").split(String.fromCharCode(10));
        const trimmed = (port ?? "").trim();
        if (/^[0-9]+$/.test(trimmed)) return `127.0.0.1:${trimmed}`;
    } catch {
        // 应用没运行，或调试策略没生效
    }
    // 以前这里会回退到固定的 9222：那个端口上可能坐着别的程序，
    // 连上去等于把词表注入到别人的页面里，所以宁可报错也不猜端口。
    throw new Error("找不到 DevToolsActivePort：GitHub Copilot 没有运行，或 WebView2 调试策略未生效");
}

export function cdpUrl(pathname = "/json/list") {
    return `http://${cdpHost()}${pathname}`;
}

// 工具脚本共用：取应用页面列表，连不上时给一句人话，而不是让调用方吃原始堆栈
export async function listAppPages() {
    let reply;
    try {
        reply = await fetch(cdpUrl(), { signal: AbortSignal.timeout(5000) });
    } catch (error) {
        const cause = error?.cause?.code ?? error?.cause?.message ?? error?.message ?? "fetch failed";
        throw new Error(`连不上调试端口（${cause}）：GitHub Copilot 没有运行，或 WebView2 调试策略没生效`);
    }
    if (!reply.ok) throw new Error(`调试端口返回 HTTP ${reply.status}：应用可能正在启动，稍后再试`);
    const list = await reply.json();
    return list.filter((target) => target.type === "page" && target.url.includes("tauri.localhost"));
}
