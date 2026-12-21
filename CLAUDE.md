# md-preview

## 目标

将原有 CLI 预览改造为 Wails 桌面应用，并使用 React + Tailwind 作为渲染界面，仍保持：

- Markdown 渲染与 `goldmark` 一致性
- HTML 安全过滤
- 文件变更自动刷新

## 关键实现

- `main.go`: CLI 参数解析、Wails 启动，以及内嵌前端资源与本地图片 Handler 的装配。
- `app.go`: `App` 结构体、`LoadMarkdown`、`CurrentVersion`、本地图片白名单、文件监听和事件发送（`markdown-updated`）。启动、路径打开、拖入和 Wiki 跳转统一把 Markdown 父目录解析为真实路径后保留文件本名，不继续解析最终文件符号链接，作为标签、审阅和监听的同一文档身份。`exportHTMLTemplate` 内嵌 Mermaid CDN 与初始化脚本，导出 HTML 在浏览器打开时自动渲染 mermaid 代码块。`newRenderer` 挂载 `goldmark-katex`，`$...$` / `$$...$$` 在服务端渲染为 KaTeX HTML（span + MathML + 内联 SVG），`markdownPolicy` 用精确白名单放行对应标签、class、em 度量内联样式和 SVG 属性。
- `frontend/src/main.tsx`: 入口同时引入 `katex/dist/katex.min.css`，为服务端渲染的 KaTeX HTML 提供字体与布局样式。
- `local_assets.go`: 解析 Markdown 相对图片路径，生成不暴露磁盘路径的资源 ID，只向 Wails WebView 提供当前文档渲染时登记的图片文件。
- `frontend/src/App.tsx`: GitHub 风格 Markdown 展示界面，订阅 `markdown-updated`，将 HTTP、HTTPS 和邮件链接交给系统默认应用。顶部 36px 横向标签条使用约 180px 可收缩矩形标签、内联文件图标和始终可见的 24px 关闭热区；活跃标签按整个标签节点做水平优先可见，不滚动正文，右端固定打开、路径和全部标签下拉。`contentHtml` 与 `theme` 联合 effect 调用 `renderMermaidBlocks`，先于 Prism 把 `pre > code.language-mermaid` 替换为 `<div class="md-mermaid">` 并渲染 SVG。
- `frontend/src/mermaid.ts`: Mermaid 渲染助手。封装 `mermaid.initialize`、`mermaid.render`、主题映射（light/sepia → default，dark → dark）和按块错误处理。源码保存在 `data-mermaid-source` 属性，主题切换时据此重渲染。
- `frontend/src/mermaid-shim.d.ts`: Mermaid 11 自带类型依赖 TS 5+ 语法，项目通过 `tsconfig.json` 的 `paths` 指向本地 shim，跳过 `node_modules/mermaid` 类型加载，避免拉入 `@types/d3-dispatch` 的语法错误。
- `frontend/src/keyboard.ts`: 纯快捷键判断。`F11` 与 macOS `Option+F11` 切换原生全屏，精确 `Ctrl+Q` 调用 Wails `Quit` 退出应用，`Ctrl+Tab` / `Ctrl+Shift+Tab` 循环切换标签；谓词测试位于 `frontend/tests/keyboard.test.ts`。
- `frontend/src/tabs.ts`: 同窗多标签纯状态模型。保存每页稳定身份、当前绝对路径、独立 Wiki 历史与滚动位置，处理路径去重、同名父目录消歧、关闭邻页优先级与空启动状态判断；单元测试位于 `frontend/tests/tabs.test.ts`，无头回归位于 `frontend/tests/tabs.mjs`。
- `frontend/src/style.css`: Tailwind 入口。
- `frontend/src/App.css`: 桌面壳与渲染内容细节样式。标签条在三套主题中保持贴顶全宽、矩形选中面和正文同色连接；正文为约 740px 居中阅读栏，右侧目录约 200px 并以竖线分隔，窄窗移到正文上方。宽表格单元格保有可读最小宽度并与代码块一样在内部横向滚动。清除 Prism 运算符、实体、URL 和 CSS 字符串的默认半透明白底，使其背景与代码块主题一致。
- `frontend/bindings` 保存 Wails 3 生成的类型与服务调用。Go 提供内嵌的 `/wails/runtime.js`，npm 的同版本运行库只用于类型检查。修改服务后先构建前端以满足嵌入要求，重新生成绑定并提交。

## 验证命令

从仓库根目录运行 `go run ./scripts/verify`。首次准备依赖用 `go mod download`、`npm --prefix frontend ci` 和 `node frontend/node_modules/playwright-core/cli.js install --only-shell chromium`。验证入口先构建 Go 要嵌入的 `frontend/dist`，再执行基础检查与无窗口 UI 测试。运行时不下载浏览器、不打开监听端口，缺少浏览器会失败。

| 功能 | 入口 | 验收方式 | 已知问题与边界 |
| --- | --- | --- | --- |
| CLI、Markdown、安全过滤、图片 | `main.go`、`app.go`、`local_assets.go` | L0 执行 Go 测试和 vet，覆盖参数、BOM、脚注、路径与图片白名单 | 切换文档后旧图片 ID 必须失效 |
| 审阅差异 | `review_diff.go`、`frontend/src/reviewDiff.ts` | L0 核对 Goldmark 正文标题、源码行号、连续变化组和五次保存，查看 `review-diff.log` | 两种布局共用同一份变化列表。行级超时显式报错，词级编辑距离超过 512 时保留整组原文。|
| 原生菜单 | `menu.go`、`frontend/src/nativeMenu.ts` | Go 建立原生条目并发送 menu-command。React 按 app、review 两组发送带序号的 menu-state，Go 在主线程忽略过期状态。含「关闭标签」「上一个标签」「下一个标签」，保留「目录」`CmdOrCtrl+T`。 | Go 持有基线和快照，React 持有视图、目录、主题、标签队列与当前变化。无头模拟无法验证平台快捷键投递。 |
| 008 原生审阅 | `scripts/verify/review*.go`、`focus.swift` | 专用 macOS 桌面运行 `-require-desktop`，回放 `-replay DIR`。核对 `review/` 的窗口树、截图、操作、磁盘记录和前台切换 | 旧证据缺审阅记录时无法通过完整回放。模拟样本只验证检查逻辑，不能证明原生控件角色和键盘投递 |
| 008 日常审阅 | `frontend/tests/localReview.mjs`、`review_bridge_test.go` | 复用原生验收的 29 步，每步核对临时讲义和磁盘基线。Node 原子替换文件后等待 Go 每秒轮询，测试桥将匹配的事件交给 React。每次保存到目标界面可见须在 3 秒内，耗时见 `headless.log` 的 `Watch to UI`，关键状态见 `review-*.png` 和 `review-*.yaml` | 重开时重建 App 并重新加载页面。未覆盖原生事件传输、进程退出、原生 WebView 和读屏播报 |
| 审阅排版 | `frontend/tests/reviewBrowser.mjs` | 用 Go 生成的 `review-pair.json` 检查表格、代码、公式、图表和源码，检查外部请求 | 复杂排版样本使用模拟桥接 |
| 快捷键、数学公式、Wiki 解析 | `keyboard.ts`、`app.go` | L0 编译并执行键盘测试，运行 KaTeX、MathML 和模拟库解析测试 | 真实 MyNotes 样本依赖特定 Windows 路径，缺失会跳过，见 tests.log |
| 构建、Mermaid、导出 | `frontend/src`、`ExportHTML` | L0 运行 TypeScript、Vite 及现有导出测试 | 图表外观、打印对话框需专项实测 |
| 主题选择 | `menu.go`、`nativeMenu.ts` | L1 依次切换三个主题并回到初始主题，每次读取系统菜单核对唯一选中项。查看 `theme-*.json` 和同名截图 | macOS 用进程菜单的 AXMenuItemMarkChar 判定单选状态。键盘焦点和读屏播报需单独检查 |
| 自动更新 | `update.go`、`update_cache.go`、`update_darwin.go`、`UpdateDialog.tsx` | L0 检查签名、缓存、进程锁和回滚。无头验证静默提示、用户选择、阅读和审阅恢复 | 未覆盖真实窗口退出及 Windows 在用文件替换 |
| 桌面加载与 Wiki 跳转 | `Wiki-Demo.md` 的 README 链接 | L1 新打包 macOS 应用，CUA 读取菜单、中文标题和链接，按角色与名称点击，等同一窗口显示 README 标题与正文 | 首次无障碍树可能只有外壳；点击回执可能为 `unverifiable`，必须回读 |
| 无窗口 UI | `frontend/tests/headless.mjs`、`frontend/tests/tabs.mjs` | 加载正式构建、模拟 Wails 接口，模拟原生菜单命令、核对三主题、Wiki 点击和返回、多标签打开/批量拖入/去重/历史与滚动隔离/sticky 标签栏与不遮挡/切页在途门禁与失败取消恢复/启动竞态/连续快捷键与关闭焦点/坏邻页跳过/审阅边界/窄窗与打印隐藏。标签回归用长文件名在 800px 第三个和 1280px 第十个检查完整当前标签，用坐标点击 ×，覆盖缩窄、重复打开、关闭邻页、后台关闭不选中、全部标签下拉、740px 阅读栏、200px 目录和宽表格/代码内部滚动。查看 ui-*.yaml、ui-*.png 和 tabs-wide-light.png | 主题、Wiki 和多标签使用模拟接口。不会连接用户浏览器或启动 Wails |
| 原生多标签 | `scripts/verify/tabs.go` | 新实例从目录别名打开 alpha.md，点「打开文件」从系统选择器打开 beta.md，点「关闭 beta.md」回到甲，重开乙后再选甲。最后必须仍只有甲乙两页，标题和正文回到甲 | 仅专用 Mac。按英文首字母选文件，需系统选择器可见两个测试文件。关闭按 AX 框的截图中心坐标点击，边缘命中另测 |
| 原生证据 | `scripts/verify` | L2 校验三种主题唯一选中项、Wiki 跳转、多标签顺序与关闭控件、无障碍点击路径、进程窗口、PNG 解码及尺寸。用 `go test ./scripts/verify` 回放正反例 | 视觉质量需查看图片。Windows 尚未接入原生验收 |

基础检查用 `-offline`。已有原生证据用 `-replay DIR`，该入口不构建、不启动 GUI，只核对保存的记录。两者和默认无窗口检查均不能证明当前版本的原生桌面行为。

原生验收用 `-require-desktop`，仅限操作员已标记的专用 macOS 测试桌面，需 Swift 编译器、macOS 打包工具、CUA Driver 及辅助功能和录屏权限。专用环境由操作员预设 `MD_PREVIEW_ISOLATED_DESKTOP=1`。该标记声明已有隔离，无法创建隔离。Wails 启动可能主动激活窗口，后台点击也无法防止启动抢焦点。共享桌面禁止设置此标记。临时构建复用前端输出和仓库内绑定，改动 Go 绑定时另做常规 Wails 构建并审查生成差异。

008 验收在临时 HOME 中用 `--review --watch` 打开合成讲义。核对五次保存得到三处净变化，J、K、菜单导航和视图切换保持定位，窄窗为 800 点。冻结 150 人时写入 152 人，确认后磁盘基线仍为 150 人，重启保留一处变化。Esc 后从菜单重入，更新到 155 人后核对查看最新变化、标记已阅、取消、确认清除和再次重启。结束使用定向中断，仅验证重启后的持久化。独立核对三种主题和窄窗截图中的遮挡、截断及对齐。

`review/focus.log` 记录审阅启动前、激活事件及末尾的前台进程号。出现前台变化时单独报告，功能通过不代表可在共享桌面运行。未覆盖 VoiceOver 播报及原生菜单退出。历史截图仅限本机复核，不上传。

临时证据目录见命令输出。只报告实际通过的层次，保留失败时的日志与最后一次窗口状态。

```bash
go test ./...
shortcut_test_dir="$(mktemp -d)"
(cd frontend && ./node_modules/.bin/tsc --target ES2020 --module commonjs --strict --outDir "$shortcut_test_dir" src/keyboard.ts tests/keyboard.test.ts)
node "$shortcut_test_dir/tests/keyboard.test.js"
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0
wails3 generate bindings -ts -b -i -names -noevents
npm --prefix frontend run build
bash build/package-mac.sh
```

多标签实测查看 `tabs/` 的 `start`、`picker-confirm`、`closed`、`again-confirm` 和 `alias-confirm`。每次选文件另存原生面板、按键与回读结果。核对同一进程和窗口的操作 JSON、标签、正文标题与 PNG。打开面板失败、选错文件或同一文件多出标签都要保留现场，结合 `tabs/focus.log` 区分驱动失败与产品故障。缺少 `tabs/` 的历史证据不能通过完整回放。离线运行 `go test ./scripts/verify -run TestTabs` 可检查脱敏的重复标签反例和合成证据。

## 发布更新

面向 main 的 PR、main 推送和版本发布复用 `.github/workflows/verify.yml`。macOS 运行构建、Go 测试、vet 和 Chromium 无头验收。PR 检查失败时下载 verification-logs，原生窗口交互另验。发布需要验证和四平台构建全部通过。

使用带中文变更说明的附注标签 `vX.Y.Z`。Release 工作流通过 Wails 3.1.0 CLI 为四份安装包分别签名，使用仓库中的 `update.pub` 验证，生成第五个附件 `manifest.json`。清单说明取自标签，客户端按纯文本显示。私钥只保存在 GitHub Actions 的 `MD_PREVIEW_UPDATE_KEY`。已发布的程序固定使用内置公钥，换钥前需规划旧版迁移。

`bash scripts/release-notes.sh vX.Y.Z` 从 origin 单独取回标签对象，校验目标为当前提交。轻量标签、缺少中文说明和合并提交占位文字会阻断发布。同一份 notes.txt 用于清单与 Release 正文，发布前再次与远端标签比对。

在 macOS 将 manifest.json 和本机架构的正式签名归档放入同一目录，构建前端后运行 `MD_PREVIEW_TEST_RELEASE_DIR=/绝对路径 go test -count=1 -v -run '^TestMacReleaseUpgrade$' .`。测试用临时应用中的 Go 测试进程模拟 0.3.3 客户端，经回环地址提供待发布包，检查退出安装后的文件身份、版本与新版 `--help`。不设置目录时使用临时密钥与合成包。此检查不覆盖线上下载、旧版窗口退出或重启后的阅读位置。

Wails Endpoint 负责选择与下载。客户端在缓存前和安装前均校验 Ed25519ph 签名。更新包和检查时间保存在用户配置目录的 `md-preview/updates/<系统>-<架构>`。应用使用共享文件锁记录活动窗口。退出安装时最后一个进程取得独占锁，以 `--help` 做无窗口启动检查。macOS 立即安装沿用窗口就绪握手。运行桌面验收时使用隔离配置，避免更新实际应用。

## 约束

- 仅提交必要文件，不要提交 `frontend/node_modules`。
- 桌面应用端口监听、HTML 输出和渲染策略保持最小复杂度，优先依赖 Wails 生命周期与事件机制。
- 新增功能或交互变更后，必须同步更新 `README.md` 中的功能特性列表和快捷键表格。
