package main

import (
	"path/filepath"
	"reflect"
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
