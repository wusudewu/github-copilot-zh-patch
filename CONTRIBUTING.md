# 参与贡献

欢迎补词、报漏译、提建议。所有贡献都基于同一个前提：**只动词表和文档，绝不修改 `github.exe` 或应用本体**——运行时注入是补丁能随应用升级存活的关键。

## 环境

- Node.js 22 或更高版本（注入器用到全局 `WebSocket`）
- GitHub Copilot 桌面端已安装，能完全退出重开
- 开发者模式已安装（`.\install-ui.ps1`）；手动调试时可直接运行 `node patch-ui/inject.mjs`

## 补词流程

1. 先让应用跑一段时间积累漏译：`npm run report`（等价 `node patch-ui/report.mjs`）
2. 整句精确匹配加进 `patch-ui/translations.json` 的 `dict`；带数字、时间的动态文案用 `rules` 的 `[正则, 替换]` 形式
3. 保存即热生效：注入器监听词表**内容**（不是时间戳），变了自动重建脚本并推回所有已附加页面，无需重启或刷新
4. 拿不准的专有名词、产品名、调色板名、术语（issue / commit / PR / token / MCP / API）不译，先对照 `ignore` 名单
5. 可选质量检查：`npm run audit`、`npm run glossary`、`npm run typeset`

提交前请跑 `npm test`（或分别 `npm run selftest` / `npm run functest`，需应用正在运行且注入器已启动），并在 PR 描述里说明补了哪些界面区域的词。

## 翻译原则

以 README「翻译原则」一节为单一事实来源，此处只列要点：

- 术语保留英文：issue、commit、PR、token、MCP、API，以及第三方产品名（Figma、Azure DevOps、Sentry…）和调色板名（Catppuccin、Ayu…）
- 按钮和菜单用短动词，长句按中文语序重写，不做逐词直译
- 代码块、输入框、编辑器内的英文一律不动
- 日期按中文习惯输出，相对时间同理

## 报漏译

开 issue 时尽量提供：

- 原文（英文精确字符串，截图更佳）
- 所在界面区域（设置 / PR 详情 / 命令面板……）
- 期望译文；拿不准可只写原文，由维护者决定

## 提交与审核

Fork → 建分支 → PR。小改动（几条词条）可以直接 PR，描述说清改了什么即可。