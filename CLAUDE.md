# md-preview

## 目标

将原有 CLI 预览改造为 Wails 桌面应用，并使用 React + Tailwind 作为渲染界面，仍保持：

- Markdown 渲染与 `goldmark` 一致性
- HTML 安全过滤
- 文件变更自动刷新

## 关键实现

- `main.go`: CLI 参数解析、Wails 启动，以及内嵌前端资源与本地图片 Handler 的装配。
- `app.go`: `App` 结构体、`LoadMarkdown`、`CurrentVersion`、本地图片白名单、文件监听和事件发送（`markdown-updated`）。`exportHTMLTemplate` 内嵌 Mermaid CDN 与初始化脚本，导出 HTML 在浏览器打开时自动渲染 mermaid 代码块。`newRenderer` 挂载 `goldmark-katex`，`$...$` / `$$...$$` 在服务端渲染为 KaTeX HTML（span + MathML + 内联 SVG），`markdownPolicy` 用精确白名单放行对应标签、class、em 度量内联样式和 SVG 属性。
- `frontend/src/main.tsx`: 入口同时引入 `katex/dist/katex.min.css`，为服务端渲染的 KaTeX HTML 提供字体与布局样式。
- `local_assets.go`: 解析 Markdown 相对图片路径，生成不暴露磁盘路径的资源 ID，只向 Wails WebView 提供当前文档渲染时登记的图片文件。
- `frontend/src/App.tsx`: GitHub 风格 Markdown 展示界面，订阅 `markdown-updated`，将 HTTP、HTTPS 和邮件链接交给系统默认应用。`contentHtml` 与 `theme` 联合 effect 调用 `renderMermaidBlocks`，先于 Prism 把 `pre > code.language-mermaid` 替换为 `<div class="md-mermaid">` 并渲染 SVG。
- `frontend/src/mermaid.ts`: Mermaid 渲染助手。封装 `mermaid.initialize`、`mermaid.render`、主题映射（light/sepia → default，dark → dark）和按块错误处理。源码保存在 `data-mermaid-source` 属性，主题切换时据此重渲染。
- `frontend/src/mermaid-shim.d.ts`: Mermaid 11 自带类型依赖 TS 5+ 语法，项目通过 `tsconfig.json` 的 `paths` 指向本地 shim，跳过 `node_modules/mermaid` 类型加载，避免拉入 `@types/d3-dispatch` 的语法错误。
- `frontend/src/keyboard.ts`: 纯快捷键判断。`F11` 与 macOS `Option+F11` 切换原生全屏，精确 `Ctrl+Q` 调用 Wails `Quit` 退出应用；谓词测试位于 `frontend/tests/keyboard.test.ts`。
- `frontend/src/style.css`: Tailwind 入口。
- `frontend/src/App.css`: 渲染内容细节样式。清除 Prism 运算符、实体、URL 和 CSS 字符串的默认半透明白底，使其背景与代码块主题一致。
- `wails.json`: 前端构建和前端文件服务配置。

## 验证命令

从仓库根目录运行 `go run ./scripts/verify`。首次准备依赖用 `go mod download`、`npm --prefix frontend ci` 和 `node frontend/node_modules/playwright-core/cli.js install --only-shell chromium`。验证入口先构建 Go 要嵌入的 `frontend/dist`，再执行基础检查与无窗口 UI 测试。运行时不下载浏览器、不打开监听端口，缺少浏览器会失败。

| 功能 | 入口 | 验收方式 | 已知问题与边界 |
| --- | --- | --- | --- |
| CLI、Markdown、安全过滤、图片 | `main.go`、`app.go`、`local_assets.go` | L0 执行 Go 测试和 vet，覆盖参数、BOM、脚注、路径与图片白名单 | 切换文档后旧图片 ID 必须失效 |
| 审阅差异 | `review_diff.go`、`frontend/src/reviewDiff.ts` | L0 核对 Goldmark 正文标题、源码行号、连续变化组和五次保存，查看 `review-diff.log` | 两种布局共用同一份变化列表。行级超时显式报错，词级编辑距离超过 512 时保留整组原文。|
| 007 原生审阅 | `scripts/verify/review*.go`、`focus.swift` | 专用 macOS 桌面运行 `-require-desktop`，回放 `-replay DIR`。核对 `review/` 的窗口树、截图、操作、磁盘记录和前台切换 | 旧证据缺审阅记录时无法通过完整回放。模拟样本只验证检查逻辑，不能证明原生控件角色和键盘投递 |
| 审阅排版 | `Review.tsx`、`reviewRender.ts`、`tests/reviewBrowser.mjs` | Go 测试输出合成快照 `review-pair.json`，无窗口测试通过模拟桥接加载它。核查 `review-reading.png`、`review-inline.png`、`review-split*.png`、`headless.log` 和网络请求。覆盖切换定位、更新提示、确认失败重试和清除基线 | 未覆盖原生 WebView 和读屏播报 |
| 快捷键、数学公式、Wiki 解析 | `keyboard.ts`、`app.go` | L0 编译并执行键盘测试，运行 KaTeX、MathML 和模拟库解析测试 | 真实 MyNotes 样本依赖特定 Windows 路径，缺失会跳过，见 tests.log |
| 构建、Mermaid、导出 | `frontend/src`、`ExportHTML` | L0 运行 TypeScript、Vite 及现有导出测试 | 图表外观、打印对话框需专项实测 |
| 主题选择 | `App.tsx` 的主题菜单 | L1 依次切换三个主题并回到初始主题，每次重开菜单核对唯一选中项。查看 `theme-*.json` 和同名截图 | macOS 的菜单单选项由 AXValue 表示选中状态。键盘焦点和读屏播报需单独检查 |
| 自动更新 | `update.go` | L0 运行更新测试，使用本地响应和测试文件 | 不覆盖真实安装替换。L1 使用临时设置关闭启动检查 |
| 桌面加载与 Wiki 跳转 | `Wiki-Demo.md` 的 README 链接 | L1 新打包 macOS 应用，CUA 读取菜单、中文标题和链接，按角色与名称点击，等同一窗口显示 README 标题与正文 | 首次无障碍树可能只有外壳；点击回执可能为 `unverifiable`，必须回读 |
| 无窗口 UI | `frontend/tests/headless.mjs` | 加载正式构建、模拟 Wails 接口，切换主题、Esc 关闭菜单、Wiki 点击和返回。查看 ui-*.yaml 和 ui-*.png | 仅覆盖前端。不会连接用户浏览器或启动 Wails |
| 原生证据 | `scripts/verify` | L2 校验三种主题唯一选中项、Wiki 跳转、无障碍点击路径、进程窗口、PNG 解码及尺寸。用 `go test ./scripts/verify` 回放正反例 | 视觉质量需查看图片。Windows 尚未接入原生验收 |

基础检查用 `-offline`。已有原生证据用 `-replay DIR`，该入口不构建、不启动 GUI，只核对保存的记录。两者和默认无窗口检查均不能证明当前版本的原生桌面行为。

原生验收用 `-require-desktop`，仅限独立测试机或虚拟机的 macOS 图形会话，需 Swift 编译器、Wails v2 CLI、CUA Driver 及辅助功能和录屏权限。专用环境由操作员预设 `MD_PREVIEW_ISOLATED_DESKTOP=1`。该标记声明已有隔离，无法创建隔离。Wails 启动可能主动激活窗口，后台点击也无法防止启动抢焦点。共享桌面禁止设置此标记。临时构建复用前端输出和仓库内绑定，改动 Go 绑定时另做常规 Wails 构建并审查生成差异。

007 验收在临时 HOME 中用 `--review --watch` 打开合成讲义。核对五次保存得到三处净变化，J、K、卡片和视图切换保持定位，窄窗为 800 点。冻结 150 人时写入 152 人，确认后磁盘基线仍为 150 人，重启保留一处变化。Esc 后按空格重入，更新到 155 人后核对查看最新变化、标记已阅、取消、确认清除和再次重启。结束使用定向中断，仅验证重启后的持久化。独立核对三种主题和窄窗截图中的遮挡、截断及对齐。

`review/focus.log` 记录审阅启动前、激活事件及末尾的前台进程号。出现前台变化时单独报告，功能通过不代表可在共享桌面运行。未覆盖 VoiceOver 播报及原生菜单退出。历史截图仅限本机复核，不上传。

在同架构的隔离 macOS 虚拟机验收时，宿主机可先执行 `go run ./scripts/verify -pack-desktop`。该命令运行 L0，用 Wails 和 Swift 编译应用与前台监测器，输出 `Bundle` 目录，全程不启动应用。只传输该目录。来宾机无需源码和开发工具，需有已登录的专用图形会话、可在 PATH 中找到且已获辅助功能与录屏权限的 CUA Driver，以及操作员设置的隔离标记。在来宾机的包目录内运行 `./verify -require-desktop -prepared`，取回其 Evidence 目录回放。保留同一次打包的 L0 日志与来宾机的 L1、L2 结果。打包成功仅证明编译和基础检查通过。

临时证据目录见命令输出。只报告实际通过的层次，保留失败时的日志与最后一次窗口状态。

```bash
go test ./...
shortcut_test_dir="$(mktemp -d)"
(cd frontend && ./node_modules/.bin/tsc --target ES2020 --module commonjs --strict --outDir "$shortcut_test_dir" src/keyboard.ts tests/keyboard.test.ts)
node "$shortcut_test_dir/tests/keyboard.test.js"
wails generate module
wails dev
wails build
npm --prefix frontend install
npm --prefix frontend run build
# With the Vite server running at http://127.0.0.1:5173:
playwright-cli open http://127.0.0.1:5173
playwright-cli run-code --filename=frontend/tests/code-theme.browser.js
```

## 约束

- 仅提交必要文件，不要提交 `frontend/node_modules`。
- 桌面应用端口监听、HTML 输出和渲染策略保持最小复杂度，优先依赖 Wails 生命周期与事件机制。
- 新增功能或交互变更后，必须同步更新 `README.md` 中的功能特性列表和快捷键表格。
