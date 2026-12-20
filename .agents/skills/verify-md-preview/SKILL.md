---
name: verify-md-preview
description: 验证 md-preview 的构建、Go 行为、macOS 主题选中状态和 Wiki 跳转。用于修复、重构、UI 变更与发布前验收。
---

# 验证 md-preview

在当前工作树的仓库根目录执行。按 [CLAUDE.md 的功能地图](../../../CLAUDE.md#验证命令) 选择检查，补测本次改动影响的用户路径。

* 日常检查用 `go run ./scripts/verify`。缺少桌面条件时记录 SKIP 与原因。
* 仅做离线检查用 `go run ./scripts/verify -offline`。需要预先准备 Go 模块与前端依赖。
* 桌面改动或发布前用 `go run ./scripts/verify -require-desktop`。要求三层 PASS 且退出码为 0。缺少依赖或权限时报告阻塞。
* 调试验收门用 `go test ./scripts/verify -v`。修改样本时同步检查反例仍能失败。

读取 Evidence 目录中的构建与测试日志。桌面检查对照 before.json、click.json、after.json 和两张 PNG，确认同一个窗口从 Wiki-Demo.md 切换到 README.md。首次读取可能只有窗口外壳。点击结果未确认时先回读，避免重复触发。

核对 theme-Light.json、theme-Dark.json 和 theme-Sepia.json。菜单重新打开后，仅目标主题的 AXMenuItem 值应为 1，另两项应为 0。对照同名 PNG 查看视觉状态。

交付时报告命令、各层结果、证据路径和未覆盖项。键盘焦点、读屏播报、图表、打印或更新需专项实测。保留失败证据，避免提交包含本机路径的原始捕获。
