---
name: verify-md-preview
description: 验证 md-preview 的构建、Go 行为和 macOS 桌面 Wiki 跳转。用于修复、重构、UI 变更与发布前验收。
---

# 验证 md-preview

在当前工作树的仓库根目录执行。按 [CLAUDE.md 的功能地图](../../../CLAUDE.md#验证命令) 选择检查，补测本次改动影响的用户路径。

* 日常检查用 `go run ./scripts/verify`。缺少桌面条件时记录 SKIP 与原因。
* 仅做离线检查用 `go run ./scripts/verify -offline`。需要预先准备 Go 模块与前端依赖。
* 桌面改动或发布前用 `go run ./scripts/verify -require-desktop`。要求三层 PASS 且退出码为 0。缺少依赖或权限时报告阻塞。
* 调试验收门用 `go test ./scripts/verify -v`。修改样本时同步检查反例仍能失败。

读取 Evidence 目录中的构建与测试日志。桌面检查对照 before.json、click.json、after.json 和两张 PNG，确认同一个窗口从 Wiki-Demo.md 切换到 README.md。首次读取可能只有窗口外壳。点击结果未确认时先回读，避免重复触发。

交付时报告命令、各层结果、证据路径和未覆盖项。桌面冒烟只覆盖真实加载、可访问控件与 Wiki 跳转。涉及视觉变化时查看截图，涉及菜单、焦点、主题、图表、打印或更新时另验对应路径。保留失败证据，避免提交包含本机路径的原始捕获。
