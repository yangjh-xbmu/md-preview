# md-preview

**一个窗口，清晰阅读本地 Markdown。**

A standalone Markdown viewer for Windows, macOS, and Linux, with live reload, Mermaid diagrams, KaTeX math, and Wiki links.

[下载最新版](https://github.com/yangjh-xbmu/md-preview/releases/latest) · [快速开始](#快速开始) · [Agent 使用场景](#让-agent-写文档随时查看预览) · [语法示例](docs/examples/syntax.md) · [反馈问题](https://github.com/yangjh-xbmu/md-preview/issues)

![md-preview 桌面实拍：米黄色主题下的 Mermaid 图表、数学公式与 JSON 高亮](docs/assets/preview.png)

打开笔记、README、课程讲义或技术方案，在独立桌面窗口中阅读。支持 Windows、macOS 和 Linux，文件保存后自动刷新。

## 下载

前往 [最新 Release](https://github.com/yangjh-xbmu/md-preview/releases/latest)，按系统下载并解压对应文件。

| 系统 | 下载文件名 | 解压后打开 |
| --- | --- | --- |
| Windows x64 | `md-preview-v版本号-windows-amd64.zip` | `md-preview.exe` |
| macOS Apple Silicon | `md-preview-v版本号-darwin-arm64.tar.gz` | `md-preview.app` |
| macOS Intel | `md-preview-v版本号-darwin-amd64.tar.gz` | `md-preview.app` |
| Linux x64 | `md-preview-v版本号-linux-amd64.tar.gz` | `md-preview` |

Linux 需要 GTK 3 与 WebKitGTK 4.0 运行库。macOS 发布包尚未经过 Apple 公证，首次打开可能需要在系统安全设置中允许运行。

## 快速开始

1. 下载并解压适合当前系统的发布包。
2. 点击「打开文件」，或将一份或多份 `.md` / `.markdown` 文件拖入窗口。
3. 在自己的编辑器中修改文件并保存，预览会自动刷新。

阅读时，窗口顶部紧贴原生标题栏显示横向标签条。点击右侧的「+ 打开」或「路径」继续添加文档；向下箭头列出全部标签，当前项高亮，可直接切换。再次打开同一路径会切回已有标签；通过目录符号链接指向同一份文档时也按真实父目录复用同一标签。若 Markdown 文件本身是符号链接，则保留链接文件名，相对图片仍按链接所在目录查找。同名文件会显示上级目录，悬停可查看完整路径。切回标签时会重读文件并恢复阅读位置。每个标签都有独立的 Wiki 浏览历史。

每个标签显示文件图标、截断文件名和始终可见的关闭 ×。窗口变窄或标签较多时，当前标签优先完整显示；标签可以横向浏览。点击后台标签的 × 只关闭该页，不会先选中它。关闭当前标签会优先切到右侧文档。关闭最后一个标签会清空已保存会话并关闭窗口。

关闭的标签页会按最近关闭顺序暂存在内存中（最多 10 份，重开应用后清空，不写入本机历史）。可通过「文件 → 重新打开关闭的标签页」或「文件 → 最近关闭」子菜单恢复，子菜单默认只显示文件名，重名时补充上级目录以示区分；恢复后会回到关闭前的阅读位置。若原文件已移动或删除，会移除该失效记录并提示文件名，当前标签、正文和阅读位置保持不变，下一次操作将继续尝试下一条记录。审阅模式或弹窗打开时，重新打开相关菜单项会暂时禁用。

直接退出应用会保留当前标签会话。不带文件路径启动时，应用会按原顺序恢复上次打开的标签并切回上次激活的标签，路径归一化后自动去重；无法读取或已删除的文件会被跳过，若全部失效则进入空状态。启动时指定了文件路径，会直接打开该文件并覆盖上次会话。会话仅保存在本机 WebView 的 `localStorage` 中，只记录版本、绝对 Markdown 路径和当前激活路径，不保存正文、Wiki 浏览历史或滚动位置。多个窗口共享同一份本地会话，以最后一次成功变更标签的窗口为准。如果本地存储不可用或数据损坏，应用会忽略历史会话并正常启动。

也可以从终端指定文件。Windows 在解压目录中运行：

```powershell
.\md-preview.exe "D:\notes\plan.md"
```

macOS 在解压目录中运行：

```bash
open ./md-preview.app --args "$PWD/plan.md"
```

Linux 在解压目录中运行：

```bash
./md-preview ./plan.md
```

想先看看效果？下载或克隆本仓库，打开 [预览样例](docs/examples/preview.md)。

## 功能特性

| 阅读内容 | 支持的体验 |
| --- | --- |
| 日常 Markdown | GFM 表格、任务列表、删除线，约 740px 居中阅读栏、右侧目录导航与脚注，宽表格和代码块内部横向滚动 |
| 技术文档 | Mermaid 图表、14 种语言的代码高亮、行号与代码复制 |
| 颜色预览 | 正文、行内代码、表格、代码块和 YAML 属性表中的颜色值旁自动显示色块，棋盘格表示透明度 |
| 课程与研究笔记 | KaTeX 行内和块级公式、YAML frontmatter 属性表 |
| 本地资料 | 相对路径图片、贴顶横向多标签、目录别名去重、全部标签列表、Wiki 链接导航、前进与返回 |
| 持续阅读 | 保存后自动刷新，Light / Dark / Sepia 三套主题，全屏 |
| 只读审阅 | 点击页边蓝线展开单处修订，相邻列表项可分别展开。窄窗口下目录移到正文上方 |
| 软件更新 | 后台检查并校验更新包，菜单圆点提示，支持稍后提醒或跳过此版本 |
| 分享与输出 | HTML 导出、打印 / PDF 输出、选中文字自动复制 |

颜色预览支持 3、4、6、8 位 HEX、RGB(A)、HSL(A) 和 CSS 命名色。为减少与编号、英文单词混淆，正文中的纯数字短色值和命名色可写成“黑色 #000”“主色：orange”，也可用行内代码标明。色块只在预览中显示，选中复制和代码复制保留原文，源文件不变。

YAML 文档头中，单个属性值、嵌套属性值和列表项都可以显示色块。请给以 `#` 开头的颜色加引号，例如 `primary: "#58CC02"`，避免 YAML 将其当作注释。

Markdown HTML 经过安全过滤。支持 PNG、JPEG、GIF、WebP 和 SVG 本地图片；HTTP、HTTPS 与邮件链接交给系统默认应用打开。

自动刷新按 Markdown 原文识别变化，包括文档头和排版语法。仅转换换行格式不会触发刷新。切换文件失败时，窗口保留当前正文和导航位置，可直接重试。

### 只读审阅（试用）

用 `md-preview --review 讲义.md` 打开文档。外部保存后，正文会自动刷新，变化所在的段落左侧会出现蓝线。点击蓝线查看该处增删，再点一次收起。可同时展开多处，展开或收起都不会标记已阅。遇到复杂排版时，蓝线会在附近展开 Markdown 原文差异。

在原生「审阅」菜单中选择「修订」可核对全文增删，选择「对照」可并排查看上次已阅和本次展示的内容。切换修订和对照视图会保留当前变化位置。

相邻列表项同时修改时，阅读页可分别查看能一一对应的条目。条目数量不一致时会展示整组源码差异。审阅菜单中的「上一处」「下一处」仍按连续修改分组导航。

- 按 J、K 前往下一处、上一处，也可以使用「审阅」菜单。选择「源码」核查 Markdown 原文，选择「排版」恢复渲染。按 Esc 或选择「阅读」返回正文，保留待审状态。
- 审阅期间再次保存会提示「有新版本」。点「查看最新变化」重新比较，点「标记已阅」只确认正在展示的版本，后续保存仍待审。所有操作均保留源文件。
- 表格无法可靠对齐时展示新旧两份。公式与图表分别渲染。审阅仅预览静态 Mermaid 流程图和时序图的安全子集。失败时保留原文。历史链接和图片不主动加载。
- 此选项默认关闭。开启后，每份成功打开的 UTF-8 文档会在用户配置目录 `md-preview/review` 下保存一份未加密的原文基线，可能包含后来删除的内容。关闭窗口后仍会保留。选择「审阅」中的「清除本机基线…」并确认，将清除该文档的本机比较依据。下次打开时从当时的内容重新开始。

### Wiki 链接支持范围

支持 `[[页面名]]`、`[[目录/页面名]]` 和 `[[页面名|显示文本]]`。点击后按当前目录、Vault / Git 工作区根目录、文件名或路径后缀查找 Markdown 文件。

跨目录搜索需要祖先目录中存在 `.obsidian` 或 `.git`。同名笔记建议写完整路径。此功能提供笔记间导航，不提供反向链接索引、PDF 阅读或 Obsidian 插件运行能力。

### 本地阅读与联网行为

本地 Markdown 的正文、公式和图表在桌面应用内渲染。默认每 24 小时在后台检查更新，可以在 **更新 → 自动检查更新** 中关闭。文档中的远程资源可能访问网络；导出 HTML 中的 Mermaid 图表通过 CDN 加载并渲染。

## 让 Agent 写文档，随时查看预览

让编程 Agent 将方案、报告或说明写入本地 Markdown，打开一次预览窗口，后续保存会自动刷新。AI 内容由你使用的 Agent 生成，md-preview 负责显示文件。

![真实桌面录屏：Agent 更新 Markdown 文件后，预览自动显示新内容](docs/assets/live-reload.gif)

将程序加入 `PATH` 后，一条命令即可打开：

```bash
md-preview ./plan.md
```

可以把以下约定加入项目的 Agent 指令：

```text
将需要我阅读的方案保存为 Markdown。
首次生成后，用 md-preview 的绝对路径打开该文件，并让进程独立于终端持续运行。
后续修改同一文件并保存，由已有窗口自动刷新。
确认窗口中的正文已显示后，再报告预览完成。
```

调用示例、Windows 后台启动方式和参数限制见 [Agent 调用指南](docs/agent-usage.md)。

## 菜单和键盘快捷键

macOS 使用屏幕顶部菜单栏，Windows 使用窗口菜单栏。「显示」中的「主题」可切换 Light、Dark、Sepia。「审阅」仅在启用 `--review` 时出现。macOS 上打开、导出、打印和切换目录也支持 Command 组合键。

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+O` | 打开 Markdown 文件 |
| `Ctrl+W`（macOS 用 `⌘W`） | 关闭当前标签（仅剩一页时关闭窗口） |
| `Ctrl+Shift+T`（macOS 用 `⌘⇧T`） | 重新打开最近关闭的标签页并恢复阅读位置 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 切换到下一个 / 上一个标签 |
| `Ctrl+S` | 导出 HTML |
| `Ctrl+P` | 打印 / 导出 PDF |
| `Ctrl+T` | 显示 / 隐藏目录导航 |
| `Enter` / `Space` | 聚焦页边蓝线时，展开或收起该处修订 |
| `J` / `K` | 修订或对照时前往下一处 / 上一处 |
| `Esc` | 从修订或对照返回阅读；标签列表或路径输入打开时先关闭对应面板。有更新对话框时先关闭对话框，已就绪的更新将稍后提醒 |
| `Alt+←` / `Alt+→` | 返回 / 前进（当前标签的 Wiki 链接导航） |
| `F11` / `Option+F11` | 全屏 / 退出全屏 |
| `Ctrl+Q` | 退出应用 |

## 更新与反馈

macOS 和 Windows 正式版默认每天检查一次，后台下载并验证更新包。多个预览窗口共享下载。菜单栏出现 **更新 •** 时，可选择 **查看更新内容…**。后台检查不会弹窗或打断阅读。

- **退出时自动安装** 默认开启。最后一个预览窗口正常退出后安装，下次启动使用新版。关闭这个选项可以保留下载，等自己决定何时安装。
- **立即重启并安装** 重新打开当前文档。如果文件和审阅基线未变，恢复阅读位置，或恢复修订、对照、源码视图和当前变化。审阅期间有新保存的版本时，请先查看最新变化或返回阅读。
- **稍后提醒** 推迟 24 小时，期间不会在退出时安装。**跳过此版本** 只跳过这一版。随时可以手动选择 **检查更新…** 再查看。
- **自动检查更新** 和 **退出时自动安装** 可以分别关闭。手动检查会显示进度和错误，下载失败可以重试。

检查更新和下载安装包时，macOS 和 Windows 会优先使用系统手动设置的代理，遇到重定向会按新地址重新选择。系统排除的地址和本机回环地址直连。没有适用的系统代理时，沿用 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY` 环境变量，未设置时直连。暂不执行 PAC 脚本或自动发现代理。

macOS v0.2.0 及更早版本需先从 [最新 Release](https://github.com/yangjh-xbmu/md-preview/releases/latest) 下载一次，解压到可写目录。Linux 仍需手动下载。开发构建不自动更新。

遇到问题，请[提交 Issue](https://github.com/yangjh-xbmu/md-preview/issues)，附上系统、应用版本、复现步骤和最小 Markdown 示例。分享前请移除文档中的私人信息。

## 开发

使用 Go、Wails、React 和 Tailwind 构建。Markdown 渲染基于 goldmark，HTML 清理使用 bluemonday。

需要 Go 1.26 或更高版本、Node.js 20 和 Wails 3.1.0 对应平台的构建依赖。Linux 使用 GTK 4 和 WebKitGTK 6.0。仓库已包含生成的绑定，日常构建无需安装 Wails CLI。

```bash
npm --prefix frontend ci
npm --prefix frontend run build
go run . README.md
```

构建与测试：

```bash
npm --prefix frontend run build
go test ./...
go build -tags production -o build/bin/ .
# macOS 打包为 .app
bash build/package-mac.sh
```

日常后台验收在仓库根目录运行。完成 `npm --prefix frontend ci` 后，首次准备无窗口浏览器，再运行验证：

```bash
node frontend/node_modules/playwright-core/cli.js install --only-shell chromium
go run ./scripts/verify
```

默认检查不打开桌面窗口。主题选择和 Wiki 导航使用模拟接口。文档审阅使用真实临时文件和 Go 轮询，检查外部保存后 3 秒内页面是否更新，以及标记已阅时是否保留尚未展示的变化。测试桥模拟 Wails 事件传输。

只跑构建和基础测试可用 `go run ./scripts/verify -offline`。用 `go run ./scripts/verify -replay DIR` 可离线复核历史桌面证据，完整回放需包含多标签操作记录。原生桌面验收需专用测试环境，详见 [开发说明](CLAUDE.md#验证命令)。

构建产物位于 `build/bin/`。开发细节与浏览器回归命令见 [CLAUDE.md](CLAUDE.md)。推送 `vX.Y.Z` 格式的标签会触发三平台构建，并将四个发布包上传到 GitHub Releases。

## 许可

本项目采用 [MIT 许可证](LICENSE)。第三方依赖遵循各自的许可证。
