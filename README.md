# GitHub Copilot 桌面端中文补丁

作者：**wusudewu**　·　维护：wusudewu　·　词表版本见 `patch-ui/translations.json` 的 `_meta`

两层补丁，都作用于 GitHub Copilot 桌面端的 `github.exe`（安装位置因机器而异，补丁不绑定具体路径），不修改程序文件，应用升级后照常可用。

| 层 | 解决什么 | 生效位置 |
| --- | --- | --- |
| 界面汉化 | 应用界面文案变中文 | 运行时注入前端页面（WebView2 调试协议） |
| 回答语言 | Copilot 用中文回答 | `%USERPROFILE%\.copilot\copilot-instructions.md` |

![界面汉化示意](images/demo.png)

## 一、界面汉化

### 原理

桌面端是 Tauri 应用，前端 bundle 压缩内嵌在 541 MB 的 `github.exe` 里，没有 i18n 资源，改文件等于重打包二进制（每次更新报废）。所以补丁换了个思路：用 WebView2 的调试协议在页面里注入一段翻译脚本，脚本用 `MutationObserver` 持续把英文文案换成中文。

- WebView2 策略（HKLM，仅对 `github.exe` 生效）：`HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments` → `github.exe` = `--remote-debugging-port=0 --remote-allow-origins=http://127.0.0.1:1`
- 端口由应用随机分配，只监听 `127.0.0.1`；实际端口写在 `%LOCALAPPDATA%\com.github.githubapp\EBWebView\DevToolsActivePort`，注入器与工具脚本都从这个文件读取
- 计划任务 `CopilotZhPatch` 在登录时启动 `patch-ui/inject.mjs`。它连的是**浏览器级**调试端点，用 `Target.setAutoAttach` 订阅目标事件：新页面一创建 WebView2 就主动上报，注入器当场附加，再用 `Page.addScriptToEvaluateOnNewDocument` 注册脚本，因此**页面刷新、新建窗口都会自动重新汉化**。稳态下没有任何轮询，空闲 CPU 实测为 0
- 漏译不用轮询采集：注入器用 `Runtime.addBinding` 在页面里挂一个回调，脚本遇到没翻译的文案当场推回来（绑定失效时每 5 分钟兜底 drain 一次）
- 词表：`patch-ui/translations.json` —— 整句映射 + 131 条动态规则 + 6 条语境规则（「思考了 12 秒」「3 分钟前」「2026 年 11 月 20 日 21:46」「新建自动化：xxx」，以及 `Daily 9:00 AM` → 「每天 09:00」这类日程转换），另有一份 `ignore` 名单记录确定不译的文案（避免它们反复落进漏译记录）。条数会随补词变化，以文件里的 `_meta.counts` 为准，别在文档里写死

### 安装

需要 Node.js 22 或更高版本（注入器用到全局 `WebSocket`，低于 22 会在启动时报错退出），以及管理员权限（写 HKLM 策略、注册计划任务）：

```powershell
cd <本补丁所在目录>
.\install-ui.ps1        # 会顺带执行 install.ps1（写中文回答指令）
```

然后完全退出并重新打开 GitHub Copilot（托盘图标 → Quit）。

### 翻译原则

- 术语保留英文：issue、commit、PR、token、MCP、API 等，以及所有第三方产品名（Figma、Azure DevOps、Sentry…）和调色板名（Catppuccin、Ayu…）
- 按钮和菜单用短动词（关闭 / 保存 / 删除 / 重命名），长句按中文语序重写，不做逐词直译
- 代码块、输入框、编辑器（`pre` / `code` / `textarea` / Monaco）内的英文一律不动
- 日期按中文习惯输出（2026 年 11 月 20 日 21:46），相对时间同理（5 分钟前、思考了 12 秒）

### 漏译怎么补


注入器会把页面上没翻译到的英文自动记录下来，写进 `patch-ui/misses.json`（跨启动累积，同一字符串只记一次）。词表收录之后这些条目会被自动剔除：注入器启动时和新条目入库前都会对照 `translations.json` 过滤，所以补充过的文案不会在 `report.mjs` 里重复出现。

补词条**不必重启**：注入器监听 `patch-ui` 目录，`translations.json` 的内容一变（`fs.watch` + 200 ms 防抖，比的是内容不是时间戳）就重建脚本并推回所有已附加的页面，日志里会写「词表已重新加载，重新注入 N 个页面」。改坏了也不会把汉化弄崩——解析失败时日志记一条 `translations.json 解析失败: …` 并继续用旧词表；若是启动时就坏，则会写「词表不可用，注入器退出」再退出，不会带着堆栈无声消失。`misses.json` 损坏时备份为 `misses.json.broken` 后重新累积。

日常用一段时间后查看还有哪些没覆盖：

```powershell
cd patch-ui
node report.mjs        # 列出还没翻译、且不像专有名词的条目
node audit.mjs         # 检查标点、空格、全半角（结果写到 patch-ui/.reports/audit.json）
node glossary.mjs      # 检查同一术语是否出现两种译法
node typeset.mjs       # 检查中英文之间是否缺空格（加 --apply 才改写词表，改写前自动备份到 .reports/）
node coverage.mjs      # 量化各界面中文覆盖率
```

把要翻译的条目补进 `translations.json` 的 `dict`（整句精确匹配）或 `rules`（`[正则, 替换]`，适合带数字、时间的动态文案），保存即可，**不用重启、也不用刷新页面**：注入器监听文件内容，变了就重建脚本并推回所有已附加的页面，日志里写「词表已重新加载，重新注入 N 个页面」。只有改坏 JSON 时才需要处理——解析失败会在日志记一条并继续用旧词表，修好后同样自动恢复。

（旧做法是重启计划任务 `Stop-ScheduledTask CopilotZhPatch; Start-ScheduledTask CopilotZhPatch`，现在只在注入器整个停掉时才需要。）

隐私取舍：只有「叶子控件」（按钮、链接、标签、标题、以及带 placeholder/aria-label/title 的元素）上的文案会被记录，聊天正文、工具输出、模型思考因命中正文区黑名单而不落盘。代价是列表卡片、议题行这类纯 `div` 文案不会被自动发现，需要时手动补进词表。


### 安全边界

界面汉化依赖 WebView2 的 CDP 调试接口，代价必须说清楚，下面每条都是实测结论：

- **CDP 无鉴权**。任何能连上该端口的本机进程都可以读取 WebView 里的聊天内容、执行任意 JS。汉化脚本正是这样工作的，这是这套方案的根本代价。
- **HTTP 发现接口不受任何限制**：实测给 `/json/version`、`/json/list` 带上任意 `Origin`（如 `http://evil.example`）都返回 200，`--remote-allow-origins` 管不到它们。
- **`--remote-allow-origins` 只约束 WebSocket 握手**，且 `Origin` 是客户端自填的请求头：实测带 `Origin: http://evil.example` 的 WS 会被拒，但本机进程只要把 Origin 写成 `http://127.0.0.1:1` 或干脆不带，就能连上。**所以它对本机没有任何防御作用**，唯一实际挡住的是浏览器里的网页（网页无法伪造 Origin）。
- **真正起作用的只有「端口不固定」**：端口每次启动随机，需要读 `DevToolsActivePort`；这能挡住扫端口的脚本和远程探测，但对同用户进程只是抬高了门槛。
- **结论**：安全边界就是「仅本机可达、无鉴权」，信任前提是「你信任这台电脑上以你身份运行的程序」。处理高敏内容时跑 `uninstall-ui.ps1` 关掉即可，回答语言那层不依赖调试端口，可以单独保留。

## 已知边界

- 原生部分仍是英文：窗口标题、系统托盘菜单、Windows 原生对话框、文件选择框。这些由 Rust 侧绘制，注入不到
- 词表是静态映射，新版本新增的文案会先显示英文，可以抓下来补进 `patch-ui/translations.json`
- 修改词表不需要重启：保存后约 0.3 秒内自动重载并重新注入（判断依据是文件内容，不是修改时间，格式化回写不会触发）

### 卸载

```powershell
.\uninstall-ui.ps1      # 删计划任务 + 停注入器 + 删 WebView2 策略
```

重启 GitHub Copilot 后界面恢复英文。

## 二、回答语言

- 文件：`%USERPROFILE%\.copilot\copilot-instructions.md`（实测桌面端唯一认的用户级指令入口，同目录的 `instructions\*.instructions.md` 也会被加载）
- 安装 / 卸载：`.\install.ps1` / `.\uninstall.ps1`，支持 `-Language traditional`
- 可重复执行，不会叠加；文件里你自己的指令会原样保留

### 自测

补丁自带两套测试，运行前需应用正在运行、注入器已启动。命令在当前目录执行即可（脚本自行定位同目录文件）：

```powershell
node patch-ui\selftest.mjs    # 汉化与基础功能：注入状态、导航、翻译行为、代码块保护、刷新持久化
node patch-ui\functest.mjs    # 应用功能：搜索、命令面板、模型设置、设置开关、会话收发、自动化新建与删除（加 --send 才会真发消息，并在收尾删掉自己建的测试会话）
```

跑测试的顺序也有讲究：**先改完词表、最后再跑自测**。自测会把当时的注入版本指纹写进 `test-results.json`，如果之后再动词表，报告里的版本就和线上实际加载的不是同一份了。

两者都以三态输出「通过 / 跳过 / 失败」，跳过表示该项在当前界面状态下无法驱动（例如找不到某个按钮），不算通过；结果分别写入 `patch-ui/test-results.json` 与 `patch-ui/functest-results.json`。

## 参与贡献

补词、报漏译、提建议都欢迎，见 [CONTRIBUTING.md](CONTRIBUTING.md)；版本沿革见 [CHANGELOG.md](CHANGELOG.md)。日常命令也可经包管理器入口运行：`npm run report|audit|glossary|typeset|coverage`，`npm test` 依次跑自测与功能测试（需应用正在运行且注入器已启动）。

注意两份结果文件的字段不一样（历史原因，消费时要分开读）：`test-results.json` 每条是 `{ name, ok, detail }`；`functest-results.json` 每条是 `{ name, status, detail }`，`status` 取值 `pass` / `fail` / `skip`。

## 只有一份，就在这里

这个文件夹既是安装目录也是源码目录：计划任务指向 `patch-ui\inject.mjs`，运行期数据（`inject.log`、`misses.json`、`inject.lock`、`inject.state.json`、`*-results.json`）也在这里，各自会重建。

**安装/重装一律在这个文件夹里双击入口**——安装脚本按自身路径注册计划任务，换个目录装就会把任务改指过去，旧目录的运行数据随之变成孤儿。

注入器被外部强杀（`Stop-Process -Force`、停止计划任务）时来不及写日志，但每 30 秒会刷新一次 `patch-ui/inject.state.json` 心跳，状态面板据此显示「上次运行 PID …，最后一次心跳 …」。

## 目录

```
一键安装.cmd           双击入口：提权后执行 install-ui.ps1（界面汉化 + 回答语言）
一键恢复.cmd           双击入口：提权后执行 restore.ps1（两层补丁一起撤掉）
查看状态.cmd           双击入口：只读检查，不弹 UAC（调用 status.ps1）
elevate.ps1            提权辅助：上面三个 .cmd 共用，负责拉起管理员 PowerShell
install.ps1            回答语言补丁：写用户级指令
uninstall.ps1          撤销回答语言补丁
install-ui.ps1         界面汉化：WebView2 策略 + 计划任务 + 顺带装指令
uninstall-ui.ps1       撤销界面汉化（-CleanMisses 可一并清理漏译记录并备份）
restore.ps1            两层一起撤销（uninstall-ui.ps1 + uninstall.ps1）
status.ps1             状态面板：回答语言指令、WebView2 策略、计划任务、注入器进程与心跳、调试端口、词表与漏译条数、注入器日志
使用说明.md            面向使用者的说明
patch/instructions.zh.md, .zh-Hant.md   指令文案（简体 / 繁體）
patch-ui/inject.mjs        注入器（常驻，CDP 事件驱动，无轮询）
patch-ui/cdp-port.mjs      调试端口解析（随机端口，从 DevToolsActivePort 读取）
patch-ui/shortcuts.mjs     快捷键判定（report 与 coverage 共用同一份键名）
patch-ui/product-names.mjs 专有名词名单（report 与 coverage 共用，避免两边判定相反）
patch-ui/test-lock.mjs     测试并发锁（带心跳与 TTL，硬杀后不会永久挡住下一次运行）
patch-ui/translations.json 词表：整句映射 + 动态规则 + 语境规则
patch-ui/selftest.mjs      汉化与基础功能自测
patch-ui/functest.mjs      应用功能测试
patch-ui/coverage.mjs      各界面中文覆盖率度量
patch-ui/report.mjs        漏译清单（读 misses.json）
patch-ui/audit.mjs         标点 / 全半角 / 空格审计
patch-ui/glossary.mjs      术语一致性审计
patch-ui/typeset.mjs       中英文之间空格审计（加 --apply 才改写词表）
patch-ui/.reports/         审计与覆盖率输出（audit.json、coverage.json、typeset 备份，备份保留最近 5 份）
patch-ui/misses.json       漏译候选（只记界面控件文案，不含聊天正文）
patch-ui/inject.log        注入日志（超过 512 KB 轮转为 inject.log.1）
patch-ui/inject.lock       单实例锁（心跳 + TTL；确认没有注入器在跑时可以删）
patch-ui/inject.state.json 心跳状态（status.ps1 据此显示上次运行到什么时候）
```
