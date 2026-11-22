// GitHub Copilot 桌面端中文补丁 · 快捷键判定
// 作者：wusudewu
//
// report.mjs（漏译清单）与 coverage.mjs（覆盖率）都要判断「这是不是一串快捷键」，
// 两边各抄一份时键名集合很快发散（一边有 Command，另一边有 Esc/Return），
// 同一个字符串会得到相反结论，所以收拢到这里，只有一份名单。

const MODIFIERS = new Set(["Ctrl", "Control", "Alt", "Option", "Shift", "Command", "Cmd", "Meta", "Win", "Super"]);

const KEY_NAMES = new Set([
    "Ctrl",
    "Control",
    "Alt",
    "Option",
    "Shift",
    "Command",
    "Cmd",
    "Meta",
    "Win",
    "Super",
    "Escape",
    "Esc",
    "Enter",
    "Return",
    "Tab",
    "Space",
    "Spacebar",
    "Backspace",
    "Delete",
    "Del",
    "Insert",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Up",
    "Down",
    "Left",
    "Right",
    "Arrow",
]);

// Copilot 把符号键写成单词，这些也属于键名
const KEY_WORDS = new Set([
    "Comma",
    "Period",
    "Backtick",
    "Backslash",
    "Slash",
    "Semicolon",
    "Apostrophe",
    "Quote",
    "Bracket",
    "Minus",
    "Plus",
    "Equal",
]);

// 有些键名写成两个词：「Left bracket」「Right bracket」「Page Up」
// 这些词只要都是已知键词，两词组合就成立
const PHRASE_WORDS = new Set([
    "left",
    "right",
    "up",
    "down",
    "arrow",
    "bracket",
    "brace",
    "paren",
    "page",
    "shift",
    "control",
    "alt",
    "command",
    "option",
    "space",
    "tab",
    "enter",
    "delete",
    "backspace",
    "home",
    "end",
]);

// 功能键只到 F24：F0 与 F25 以上不是真实按键
const F_KEY = /^F(?:[1-9]|1\d|2[0-4])$/;

const isKeySegment = (part) => {
    if (KEY_NAMES.has(part) || KEY_WORDS.has(part)) return true;
    if (F_KEY.test(part)) return true;
    if (/^[A-Za-z0-9]$/.test(part)) return true;
    const words = part.trim().split(/\s+/).map((word) => word.toLowerCase());
    return words.length === 2 && words.every((word) => PHRASE_WORDS.has(word));
};

// 至少两段、必须带修饰键、每段都能认成键名：
// 「Ctrl 相关内容」「x+y」不会被误判，而「Ctrl + Left bracket」能认出来。
export const isShortcut = (text) => {
    const parts = text.split("+").map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) return false;
    if (!parts.some((part) => MODIFIERS.has(part))) return false;
    return parts.every((part) => MODIFIERS.has(part) || isKeySegment(part));
};
