package main

import (
	"bytes"
	"sort"
	"strings"

	"github.com/yuin/goldmark/ast"
	table "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/text"
)

type ReviewHeading struct {
	Line  int    `json:"line"`
	Title string `json:"title"`
}

type ReviewBlock struct {
	Items []int  `json:"items,omitempty"`
	Start int    `json:"start"`
	End   int    `json:"end"`
	HTML  string `json:"html"`
	Error string `json:"error,omitempty"`
}

// Keep original line numbers, including frontmatter. Rendering the same
// parsed tree preserves lists, table headers and fenced code around edits.
func (a *App) reviewDocument(source string) ([]ReviewHeading, []ReviewBlock) {
	raw := []byte(source)
	_, body := extractFrontmatter(raw)
	doc := a.md.Parser().Parse(text.NewReader(body))
	lines := strings.Split(source, "\n")
	starts := []int{0}
	for i, c := range raw {
		if c == '\n' {
			starts = append(starts, i+1)
		}
	}
	headings := []ReviewHeading{}
	blocks := []ReviewBlock{}
	ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if image, ok := n.(*ast.Image); entering && ok {
			image.Destination = nil
		}
		return ast.WalkContinue, nil
	})
	for n := doc.FirstChild(); n != nil; n = n.NextSibling() {
		pos := n.Pos()
		// A GFM table can inherit the preceding paragraph's position.
		if _, ok := n.(*table.Table); ok && n.FirstChild() != nil {
			if cell := n.FirstChild().FirstChild(); cell != nil && cell.Lines().Len() > 0 {
				pos = cell.Lines().At(0).Start
			}
		}
		if pos < 0 || pos > len(body) {
			continue
		}
		start := sort.SearchInts(starts, len(raw)-len(body)+pos+1)
		if h, ok := n.(*ast.Heading); ok && h.Lines().Len() > 0 {
			headings = append(headings, ReviewHeading{Line: start, Title: strings.TrimSpace(string(h.Lines().Value(body)))})
		}
		var buf bytes.Buffer
		block := ReviewBlock{Start: start}
		if _, ok := n.(*ast.List); ok {
			for item := n.FirstChild(); item != nil; item = item.NextSibling() {
				block.Items = append(block.Items, sort.SearchInts(starts, len(raw)-len(body)+item.Pos()+1))
			}
		}
		if err := a.md.Renderer().Render(&buf, body, n); err != nil {
			block.Error = "此段排版失败"
		} else if strings.Contains(buf.String(), `class="katex-error"`) {
			block.Error = "公式排版失败"
		} else {
			block.HTML = a.policy.Sanitize(buf.String())
		}
		blocks = append(blocks, block)
	}
	for i := range blocks {
		end := len(lines)
		if i+1 < len(blocks) {
			end = blocks[i+1].Start - 1
		}
		for end > blocks[i].Start && strings.TrimSpace(lines[end-1]) == "" {
			end--
		}
		blocks[i].End = end
	}
	return headings, blocks
}
