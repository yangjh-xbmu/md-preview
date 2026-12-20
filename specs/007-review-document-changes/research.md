# 007 审阅组件选型实测

2026-12-20，基于 md-preview 的 b3b251a。目标是复用现成组件，同时保留现有 Markdown 渲染、清理和离线阅读能力。以下为原型选型建议，尚未引入生产依赖。

## 推荐组合

| 层次 | 候选及实测 | 建议 |
| --- | --- | --- |
| 原文差异 | [jsdiff](https://github.com/kpdecker/jsdiff) 9.0.0 与 [diff2html](https://github.com/rtfpessoa/diff2html) 3.8.17 | 用原文差异确定变化。源码核查直接复用行内和左右布局。补丁上下文可能合并相邻变化，导航计数遵守 FR-02。 |
| 排版正文 | [htmldiff-js](https://github.com/dfoverdx/htmldiff-js) 1.0.5 | 在已清理的普通段落及结构稳定的表格上试用。不能作为唯一变化检测器。输出仍须按现有安全边界检查。 |
| 公式与图表 | 项目现有 KaTeX、Mermaid | 独立渲染新旧块。避免把增删标记插进公式结构或图表语法。渲染失败保留可核对源码。 |
| 表格结构 | [@tangkikodo/mdiff](https://github.com/allmonday/mdiff) 0.1.0 | 能给出修改单元格及链接节点。额外引入另一套 Markdown 解析规则，先作为复杂表格对齐的备选。 |

[Rich Markdown Diff](https://github.com/phine-apps/rich-markdown-diff) 的双视图、公式和图表功能与目标接近。它是 VS Code 扩展，入口依赖编辑器环境。[差异模块](https://github.com/phine-apps/rich-markdown-diff/blob/main/src/markdownDiff.ts) 使用 markdown-it 和 htmldiff-js。直接复用基础库可保留本项目的渲染路径。未运行该扩展。

[md-diff](https://github.com/rmp/md-diff) 1.0.7 可独立嵌入。在无窗口 Chromium 中启用 gfm 并设置左右内容，简单表格仍显示竖线，结果区内表格元素为零，公式与图表未生成排版结果。暂不选作主视图。

## 实验与反例

在临时目录用项目 newRenderer 和 markdownPolicy 生成新旧 HTML，再调用 htmldiff-js。源码组对同一批输入调用 createTwoFilesPatch，将补丁交给 diff2html 的 line-by-line 和 side-by-side。测试入口由 Vite 3.2.11 打包，在拦截外部请求的无窗口 Chromium 中执行。

| 输入变化 | 排版差异实测 |
| --- | --- |
| 本研究采用问卷调查法。改为本研究采用深度访谈法。 | 只标记问卷调查与深度访谈 |
| 研究样本120人改为研究样本150人 | 标记完整旧数字和新数字 |
| 两列表格甲行人数从 120 改为 150 | 仅目标单元格出现增删标记 |
| 行内公式 x 的平方改为立方 | 标记插入 MathML 和公式注解内部，需隔离 |
| 同名链接“来源”从 a.md 指向 b.md | 只留下新地址，缺少可见变化标记 |
| Mermaid 的 A 到 B 改为 A 到 C | 增删标记进入图表代码，不能直接交给图表解析器 |
| 加粗语法从双星号改为双下划线 | 两份排版完全相同，未标出源码变化 |

源码组 7 例 × 2 种布局均生成新增和删除标记，链接样例另外确认两个地址都在结果中。此检查只验证输出结构。未验证完整 Wails 应用、视觉排版、复杂表格移动、长文性能和无障碍操作。集成前应补齐这些检查，并确认差异输出无脚本执行、外部请求或本地资源泄露。
