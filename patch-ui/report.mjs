// GitHub Copilot 桌面端中文补丁 · 漏译清单
// 作者：wusudewu

import { readFileSync } from "node:fs";

import { productNameRegExp } from "./product-names.mjs";
import { isShortcut } from "./shortcuts.mjs";

const dir = new URL(".", import.meta.url);

// 缺文件时给一句人话，别让维护者对着 ENOENT 堆栈猜
const readJson = (name, hint = "") => {
    try {
        return JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    } catch (error) {
        const reason = error.code === "ENOENT" ? "文件不存在" : error.message;
        console.log(`读不到 ${name}：${reason}${hint ? "。" + hint : ""}`);
        process.exit(1);
    }
};

const misses = readJson("misses.json", "先让补丁跑一段时间，漏译会自动累积到这里");
const data = readJson("translations.json", "词表缺失，补丁目录不完整");
// 规则是手写的正则，一条写错就整份报告崩掉；这里点名是哪一条
const rules = data.rules.map(([re], index) => {
    try {
        return new RegExp(re);
    } catch (error) {
        console.log(`translations.json 第 ${index + 1} 条规则的正则无效：${re}（${error.message}）`);
        process.exit(1);
    }
});


const isIdentifierLike = (text) => {
    if (text.startsWith("@") || text.startsWith("```") || text.startsWith("//")) return true;
    if (text.startsWith(".") || text.startsWith("`")) return true;
    if (text.includes("/") && !text.includes(" ")) return true;
    return false;
};

// 专有名词名单来自 product-names.mjs；这里只补 report 额外要放过的东西：代码标识符
const productNames = productNameRegExp();
const CODE_KEYWORD = /^(const|function|return|let|var|class|import|export)$/;

// 同一行里两段文案被当成一个文本节点上报（`Insights, Insights require…`），
// 后半句小写开头或重复前半句，都是拼接痕迹：这类串进词表也永远匹配不上。
const looksConcatenated = (text) => {
    const match = /^(.{2,60}?), (.+)$/.exec(text);
    if (!match) return false;
    const [, head, tail] = match;
    if (tail.startsWith(head.slice(0, Math.min(head.length, 20)))) return true;
    return /^[a-z]/.test(tail);
};
const left = misses.filter(
    (text) =>
        !Object.hasOwn(data.dict, text) &&
        !rules.some((rule) => rule.test(text)) &&
        !productNames.test(text) &&
        !CODE_KEYWORD.test(text) &&
        !isShortcut(text) &&
        !isIdentifierLike(text) &&
        !looksConcatenated(text),
);

console.log("真正待翻:", left.length);
left.forEach((item) => console.log("* " + item));
