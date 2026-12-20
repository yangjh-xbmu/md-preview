package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestReviewHeadingLocations(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lecture.md")
	before := "---\ntitle: A\n---\n# 导论\n\n```md\n# 示例\n```\n\n方法\n----\n\n样本 120 人"
	after := "# 修改版\n\n## 结果\n样本 150 人"
	saveNote(t, path, before)
	a := reviewApp(t, t.TempDir(), path)
	a.LoadMarkdown()
	saveNote(t, path, after)
	pair := begin(t, a, before, after)
	if !reflect.DeepEqual(pair.BaselineHeadings, []ReviewHeading{{4, "导论"}, {10, "方法"}}) ||
		!reflect.DeepEqual(pair.ShownHeadings, []ReviewHeading{{1, "修改版"}, {3, "结果"}}) {
		t.Fatalf("unexpected headings: %v / %v", pair.BaselineHeadings, pair.ShownHeadings)
	}
}

func TestReviewRenderedPair(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lecture.md")
	samples := [][2]string{
		{"# 研究设计", "# 研究方法"},
		{"样本共 **120** 人。", "样本共 **150** 人。"},
		{"- 访谈\n- 问卷", "- 访谈\n- 观察"},
		{"|组别|人数|\n|---|---|\n|甲|120|\n|乙|80|", "|组别|人数|\n|---|---|\n|甲|150|\n|乙|80|"},
		{"公式 $x^2$", "公式 $x^3$"},
		{"```mermaid\ngraph LR\nA-->B\n```", "```mermaid\ngraph LR\nA-->C\n```"},
		{"[来源](https://untrusted.invalid/a)", "[来源](https://untrusted.invalid/b)"},
		{"**强调**", "__强调__"},
		{"```go\nx := 1\nreturn x\n```", "```go\nx := 2\nreturn x\n```"},
		{"|姓名|\n|---|\n|李|", "|姓名|组|\n|---|---|\n|李|甲|"},
		{"![历史图](https://untrusted.invalid/old.png)", "图片已移除"},
		{"公式 $\\frac{1$", "公式 $x+1$"},
		{"```mermaid\ngraph LR\nA-->\n```", "```mermaid\ngraph LR\nA-->D\n```"},
		{"<script>window.evil=1</script>", "纯文本"},
		{"最后一段。", "结论。"},
		{"|组|人数|\n|---|---|\n|甲|1|", "|组|人数|\n|---|---|\n|甲|1|\n|乙|2|"},
		{"```go\na()\nkeep()\nb()\n```", "```go\na(1)\nkeep()\nb(2)\n```"},
		{"```mermaid\ngraph LR\nX-->Y\nclick X \"https://untrusted.invalid/\"\n```", "```mermaid\ngraph LR\nX-->Z\nclick X \"https://untrusted.invalid/\"\n```"},
		{"- 甲\n- 乙", "- 甲\n- 丙\n- 乙"},
		{"~~旧价~~ 360", "~~旧价~~ 450"},
		{"> ```go\n> unchanged()\n> ```\n>\n> 旧段落\n> 末行", "> ```go\n> unchanged()\n> ```\n>\n> 新段落\n> 末行"},
		{"一行甲\n不变的中间行\n尾行乙", "一行丙\n不变的中间行\n尾行丁"},
		{"段首\n段尾", "段首\n段中新句\n段尾"},
		{"- 列首\n  列尾", "- 列首\n  列中\n  列尾"},
		{"[资料](a.md)\n中间行\n甲", "[资料](b.md)\n中间行\n乙"},
	}
	var baseline, shown []string
	for _, sample := range samples {
		baseline = append(baseline, sample[0])
		shown = append(shown, sample[1])
	}
	old, next := strings.Join(baseline, "\n\n"), strings.Join(shown, "\n\n")
	saveNote(t, path, old)
	a := reviewApp(t, t.TempDir(), path)
	a.LoadMarkdown()
	saveNote(t, path, next)
	pair := begin(t, a, old, next)
	if len(pair.BaselineBlocks) < 13 || len(pair.ShownBlocks) < 13 {
		t.Fatal("missing formatted blocks")
	}
	for _, test := range []struct {
		line int
		want string
	}{{1, "<h1"}, {3, "<strong>120</strong>"}, {5, "<ul>"}, {8, "<table>"}, {13, "katex"}, {15, "language-mermaid"}} {
		found := false
		for _, b := range pair.BaselineBlocks {
			if b.Start == test.line && strings.Contains(b.HTML, test.want) {
				found = true
			}
		}
		if !found {
			t.Errorf("line %d: missing %s", test.line, test.want)
		}
	}
	for _, b := range pair.BaselineBlocks {
		if strings.Contains(b.HTML, "<script") || strings.Contains(b.HTML, "old.png") {
			t.Fatal("active content in historical block")
		}
	}
	if dir := os.Getenv("MD_PREVIEW_REVIEW_FIXTURE"); dir != "" {
		data, err := json.Marshal(pair)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "review-pair.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if dir := os.Getenv("MD_PREVIEW_REVIEW_FIXTURE"); dir != "" {
		const base = `# 生成式人工智能与新闻生产

## 一、研究背景

从选题策划到稿件核查，生成式人工智能正逐步进入新闻编辑室。工具缩短了初稿写作时间，也让编辑重新思考哪些判断必须由人完成。

## 二、研究方法

本研究选取了 120 名新闻从业者。

研究覆盖报社、广播电视台和数字媒体。

我们采用问卷调查，考察智能工具对采编流程的影响。

## 三、主要发现

受访者平均每周使用智能工具 3 次。

| 采编环节 | 主要用途 | 人工复核 |
| --- | --- | --- |
| 资料整理 | 提取线索 | 溯源 |
| 稿件撰写 | 整理结构 | 校对 |
| 事实核查 | 交叉比对 | 数据原件 |
`
		shown := strings.NewReplacer("120", "150", "问卷调查", "深度访谈", "3 次", "5 次").Replace(base)
		saveNote(t, path, base)
		lecture := reviewApp(t, t.TempDir(), path)
		lecture.LoadMarkdown()
		saveNote(t, path, shown)
		data, err := json.Marshal(begin(t, lecture, base, shown))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "lecture-pair.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
}
