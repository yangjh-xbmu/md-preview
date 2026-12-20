---
name: verify-md-preview
description: 验证 md-preview 的构建、Go 行为、macOS 主题选中状态、Wiki 跳转和 007 文档审阅。用于修复、重构、UI 变更与发布前验收。
---

# 验证 md-preview

在当前工作树的仓库根目录执行。按 [CLAUDE.md 的功能地图](../../../CLAUDE.md#验证命令) 选择检查，补测本次改动影响的用户路径。

* 日常用 `go run ./scripts/verify`。L0 后使用 Chromium Headless Shell 和模拟 Wails 接口，检查 `headless.log`、`ui-*.yaml` 和 `ui-*.png`。缺少浏览器时按开发说明处理，禁止切换有窗口浏览器。
* 只运行构建、键盘和 Go 检查用 `go run ./scripts/verify -offline`。回放已有原生证据用 `go run ./scripts/verify -replay DIR`，要求主题、Wiki 和审阅证据齐全，只证明该目录的历史证据符合检查条件。
* 原生验收只在操作员已标记的专用 macOS 测试桌面运行 `go run ./scripts/verify -require-desktop`。要求三层 PASS 且退出码为 0。禁止自行设置隔离标记、在共享桌面启动 Wails、抢焦点或借用用户窗口。缺少隔离环境时明确报告原生未验。
* 同架构 macOS 虚拟机可分两段执行。在宿主运行 `go run ./scripts/verify -pack-desktop`，将输出的 Bundle 交给已由操作员标记的隔离机。仅在来宾机运行 `./verify -require-desktop -prepared`。分别留存 L0 和 L1、L2 证据，隔离与权限要求同上。
* 调试验收门用 `go test ./scripts/verify -v`。修改样本时同步检查反例仍能失败。

读取 Evidence 目录中的构建与测试日志。仅原生验收或回放时核对以下桌面证据。对照 before.json、click.json、after.json 和两张 PNG，确认同一个窗口从 Wiki-Demo.md 切换到 README.md。首次读取可能只有窗口外壳。点击结果未确认时先回读，避免重复触发。

核对 theme-Light.json、theme-Dark.json 和 theme-Sepia.json。菜单重新打开后，仅目标主题的 AXMenuItem 值应为 1，另两项应为 0。对照同名 PNG 查看视觉状态。

007 另查 `review/` 下的 JSON 和 PNG。核对三种主题、三处累计变化、第二处对照和 800 点窄窗、源码、更新提示、重启、清除和复开。逐步比对 `*-disk.json` 的源文件与基线，确认 150 人时不能提前标记 152 人。检查 `focus.log` 中启动、操作和退出期间的前台切换。前台变化需明确报告，无法据此解除共享桌面限制。用 `go test ./scripts/verify -run 'TestReview|TestFocus'` 检查合成反例，禁止把模拟通过当作原生通过。

交付时报告命令、各层结果、证据路径和未覆盖项。键盘焦点、读屏播报、图表、打印或更新需专项实测。保留失败证据，避免提交包含本机路径的原始捕获。
