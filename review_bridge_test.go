package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A test-only substitute for Wails transport. Paths never come from the page.
func TestReviewBridge(t *testing.T) {
	if os.Getenv("MD_PREVIEW_TEST_PIPE") != "1" {
		return
	}
	dir := t.TempDir()
	file := filepath.Join(dir, "课堂讲义.md")
	cfg := filepath.Join(dir, "review")
	in, out := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	var app *App
	var updates <-chan PreviewPayload
	stop := func() {}
	defer func() { stop() }()
	failNext := false
	for {
		var q struct{ Method, Arg, Revision string }
		if err := in.Decode(&q); err == io.EOF {
			return
		} else if err != nil {
			t.Fatal(err)
		}
		var value any
		var err error
		if app == nil && q.Method != "start" {
			t.Fatal("start required")
		}
		switch q.Method {
		case "start":
			stop()
			if app == nil {
				saveNote(t, file, q.Arg)
			}
			app = reviewApp(t, cfg, file)
			updates, stop = watchReview(t.Context(), app)
			value = file
		case "waitForUpdate":
			timeout := time.After(3 * time.Second)
			for value == nil {
				select {
				case p, ok := <-updates:
					if !ok {
						value = map[string]string{"failure": "watcher stopped before update"}
					} else if p.source == q.Arg {
						value = p
					}
				case <-timeout:
					value = map[string]string{"failure": "no matching watcher event within 3s"}
				}
			}
		case "disk":
			doc, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := os.ReadFile(filepath.Join(cfg, sourceVersion([]byte(app.currentFilePath()))+".json"))
			if err != nil {
				t.Fatal(err)
			}
			value = map[string]any{"doc": string(doc), "base": json.RawMessage(raw)}
		case "LoadMarkdown":
			value = app.LoadMarkdown()
		case "ReviewSources":
			value, err = app.ReviewSources(q.Arg)
		case "BeginReview":
			value, err = app.BeginReview(q.Arg)
		case "EndReview":
			err = app.EndReview(q.Arg)
		case "failNextMark":
			failNext = true
		case "MarkReviewed":
			if failNext {
				failNext = false
				app.reviewDir = file // A regular file cannot contain the baseline.
				_, err = app.MarkReviewed(q.Arg)
				app.reviewDir = cfg
				if err == nil {
					t.Fatal("mark unexpectedly succeeded")
				}
				value = map[string]string{"failure": err.Error()}
				err = nil
			} else {
				value, err = app.MarkReviewed(q.Arg)
			}
		case "ClearBaseline":
			err = app.ClearBaseline(q.Arg, q.Revision)
		default:
			t.Fatal("unexpected method", q.Method)
		}
		if err != nil {
			t.Fatal(q.Method, err)
		}
		if err = out.Encode(value); err != nil {
			t.Fatal(err)
		}
	}
}

func watchReview(parent context.Context, app *App) (<-chan PreviewPayload, func()) {
	ctx, cancel := context.WithCancel(parent)
	updates := make(chan PreviewPayload, 8)
	app.cfg.Watch = true
	go func() {
		defer close(updates)
		app.watchForChanges(ctx, func(p PreviewPayload) {
			select {
			case updates <- p:
			case <-ctx.Done():
			}
		})
	}()
	return updates, func() {
		cancel()
		for range updates {
		}
	}
}
