package main

import (
	"bytes"
	"strings"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
)

type ReviewHeading struct {
	Line  int    `json:"line"`
	Title string `json:"title"`
}

// Count original source lines, including frontmatter. Parsing alone never
// resolves assets or renders HTML from an older snapshot.
func (a *App) reviewHeadings(source string) []ReviewHeading {
	raw := []byte(source)
	_, body := extractFrontmatter(raw)
	doc := a.md.Parser().Parse(text.NewReader(body))
	offset := len(raw) - len(body)
	line := 1 + bytes.Count(raw[:offset], []byte("\n"))
	previous := 0
	headings := []ReviewHeading{}
	for node := doc.FirstChild(); node != nil; node = node.NextSibling() {
		h, ok := node.(*ast.Heading)
		if ok && h.Lines().Len() > 0 {
			start := h.Lines().At(0).Start
			line += bytes.Count(body[previous:start], []byte("\n"))
			previous = start
			headings = append(headings, ReviewHeading{Line: line, Title: strings.TrimSpace(string(h.Lines().Value(body)))})
		}
	}
	return headings
}
