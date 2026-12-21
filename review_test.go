package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestReviewOptIn(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want bool
	}{
		{[]string{"doc.md"}, false},
		{[]string{"--review", "doc.md"}, true},
	} {
		cfg, err := parseArgs(tc.args, io.Discard)
		if err != nil || cfg.Review != tc.want || !cfg.Watch || cfg.File != "doc.md" {
			t.Errorf("parseArgs(%q) = %+v, %v; want review=%t, watch=true, file=doc.md", tc.args, cfg, err, tc.want)
		}
	}
}

func saveNote(t *testing.T, path, source string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(source), 0600); err != nil {
		t.Fatal(err)
	}
}

func reviewApp(t *testing.T, dir, path string) *App {
	t.Helper()
	app, err := NewApp(config{File: path, Review: true})
	if err != nil {
		t.Fatal(err)
	}
	app.reviewDir = dir
	return app
}

func begin(t *testing.T, a *App, base, shown string) ReviewPair {
	t.Helper()
	p := a.LoadMarkdown()
	if p.Error != "" || p.Review == nil || p.Review.Error != "" {
		t.Fatalf("preview: %+v / %+v", p, p.Review)
	}
	pair, err := a.BeginReview(p.Review.Epoch)
	if err != nil || pair.Token == "" || pair.Baseline != base || pair.Shown != shown {
		t.Fatalf("pair=%+v err=%v", pair, err)
	}
	return pair
}

func TestReviewOnlyConfirmsShownSnapshot(t *testing.T) {
	root := t.TempDir()
	path, dir := filepath.Join(root, "docs", "a.md"), filepath.Join(root, "private")
	saveNote(t, path, "A")
	a := reviewApp(t, dir, path)
	first := a.LoadMarkdown()
	if first.Review == nil || first.Review.Pending || first.Review.Error != "" {
		t.Fatal(first.Review)
	}
	saveNote(t, path, "B")
	pair := begin(t, a, "A", "B")
	saveNote(t, path, "C\r\n")
	p := a.LoadMarkdown()
	if !p.Review.Updated || !p.Review.Pending {
		t.Fatal(p.Review)
	}
	sources, err := a.ReviewSources(p.Review.Epoch)
	if err != nil || sources.Token != "" || sources.Baseline != "A" || sources.Shown != "C\n" || len(sources.ShownBlocks) != 1 {
		t.Fatal(sources, err)
	}
	if _, err := a.ReviewSources("other"); err == nil {
		t.Fatal("unrelated document exposed")
	}
	status, err := a.MarkReviewed(pair.Token)
	if err != nil || !status.Pending || status.Updated {
		t.Fatal(status, err)
	}
	if _, err = a.MarkReviewed(pair.Token); err == nil {
		t.Fatal("replayed token")
	}
	begin(t, a, "B", "C\n")
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "C\r\n" {
		t.Fatal("source changed")
	}
	files, err := os.ReadDir(filepath.Dir(path))
	if err != nil || len(files) != 1 {
		t.Fatal("unexpected files beside source")
	}
	saveNote(t, path, "D")
	begin(t, reviewApp(t, dir, path), "B", "D")
}

func TestReviewRollbackAndReadFailure(t *testing.T) {
	root := t.TempDir()
	path, dir := filepath.Join(root, "a.md"), filepath.Join(root, "db")
	saveNote(t, path, "A")
	a := reviewApp(t, dir, path)
	a.LoadMarkdown()
	saveNote(t, path, "B")
	pair := begin(t, a, "A", "B")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if p := a.LoadMarkdown(); p.Error == "" {
		t.Fatal("missing read error")
	}
	if _, err := a.MarkReviewed(pair.Token); err == nil {
		t.Fatal("marked while unreadable")
	}
	saveNote(t, path, "A")
	if s := a.LoadMarkdown().Review; s.Pending || !s.Updated {
		t.Fatal(s)
	}
	if s, err := a.MarkReviewed(pair.Token); err != nil || !s.Pending {
		t.Fatal(s, err)
	}
	begin(t, a, "B", "A")
	saveNote(t, path, "")
	begin(t, a, "B", "")
}

func TestReviewSwitchAndClear(t *testing.T) {
	root := t.TempDir()
	path, other, dir := filepath.Join(root, "a.md"), filepath.Join(root, "two", "a.md"), filepath.Join(root, "db")
	saveNote(t, path, "A")
	saveNote(t, other, "X")
	a := reviewApp(t, dir, path)
	first := a.LoadMarkdown()
	saveNote(t, path, "B")
	pair := begin(t, a, "A", "B")
	if p := a.SetFile(path + ".missing.md"); p.Error == "" {
		t.Fatal("missing error")
	}
	if err := a.EndReview(pair.Token); err != nil {
		t.Fatal(err)
	}
	if _, err := a.MarkReviewed(pair.Token); err == nil {
		t.Fatal("accepted ended token")
	}
	pair = begin(t, a, "A", "B")
	a.SetFile(other)
	if _, err := a.MarkReviewed(pair.Token); err == nil {
		t.Fatal("cross-document token")
	}
	saveNote(t, other, "Y")
	begin(t, a, "X", "Y")
	p := a.SetFile(path)
	if _, err := a.BeginReview(first.Review.Epoch); err == nil {
		t.Fatal("stale document")
	}
	begin(t, a, "A", "B")
	if err := a.ClearBaseline(p.Review.Epoch, p.Review.Revision); err != nil {
		t.Fatal(err)
	}
	if s := a.LoadMarkdown().Review; !s.Cleared {
		t.Fatal(s)
	}
	saveNote(t, path, "C")
	begin(t, reviewApp(t, dir, path), "C", "C")
	begin(t, reviewApp(t, dir, other), "X", "Y")
}

func TestReviewBaselineSharedAcrossDirectoryAliases(t *testing.T) {
	root := physicalTempDir(t)
	docs := filepath.Join(root, "docs")
	path := filepath.Join(docs, "a.md")
	saveNote(t, path, "A")
	alias := filepath.Join(root, "alias")
	requireSymlink(t, docs, alias)

	a := reviewApp(t, filepath.Join(root, "db"), filepath.Join(alias, "a.md"))
	first := a.LoadMarkdown()
	if first.Error != "" || first.FilePath != path || first.Review == nil || first.Review.Pending {
		t.Fatalf("initial review: %+v", first)
	}
	saveNote(t, path, "B")
	reopened := a.SetFile(path)
	if reopened.Error != "" || reopened.FilePath != first.FilePath {
		t.Fatalf("reopened review document: %+v", reopened)
	}
	begin(t, a, "A", "B")
}

func TestReviewDoesNotExposeSnapshotsInPreview(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.md")
	saveNote(t, path, "SECRET_OLD")
	a := reviewApp(t, t.TempDir(), path)
	a.LoadMarkdown()
	saveNote(t, path, "<!-- SECRET_NEW -->")
	p := a.LoadMarkdown()
	b, err := json.Marshal(p)
	if err != nil || bytes.Contains(b, []byte("SECRET_")) {
		t.Fatal(string(b), err)
	}
}

func TestReviewWindowConflict(t *testing.T) {
	dir, path := t.TempDir(), filepath.Join(t.TempDir(), "a.md")
	saveNote(t, path, "A")
	a, b := reviewApp(t, dir, path), reviewApp(t, dir, path)
	a.LoadMarkdown()
	saveNote(t, path, "B")
	first := begin(t, a, "A", "B")
	saveNote(t, path, "C")
	second := begin(t, b, "A", "C")
	start := make(chan struct{})
	results := make(chan string, 2)
	commit := func(app *App, p ReviewPair) {
		<-start
		if _, err := app.MarkReviewed(p.Token); err != nil {
			results <- ""
		} else {
			results <- p.Shown
		}
	}
	go commit(a, first)
	go commit(b, second)
	close(start)
	one, two := <-results, <-results
	if (one == "") == (two == "") {
		t.Fatalf("expected exactly one confirmation, got %q and %q", one, two)
	}
	begin(t, reviewApp(t, dir, path), one+two, "C")
}

func TestReviewStoreFailureAndRetry(t *testing.T) {
	dir, path := t.TempDir(), filepath.Join(t.TempDir(), "a.md")
	saveNote(t, path, "A")
	a := reviewApp(t, dir, path)
	a.LoadMarkdown()
	saveNote(t, path, "B")
	pair := begin(t, a, "A", "B")
	name := filepath.Join(dir, sourceVersion([]byte(a.currentFilePath()))+".json")
	lock, err := os.OpenFile(name+".lock", os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err := lockPreviewFile(lock, false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.MarkReviewed(pair.Token); err == nil {
		t.Fatal("overwrote locked baseline")
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	begin(t, reviewApp(t, dir, path), "A", "B")
	saveNote(t, path, "C")
	if s, err := a.MarkReviewed(pair.Token); err != nil || !s.Pending {
		t.Fatal(s, err)
	}
	begin(t, reviewApp(t, dir, path), "B", "C")
	saveNote(t, name, "{}")
	p := reviewApp(t, dir, path).LoadMarkdown()
	if p.Error != "" || p.Review.Error == "" || p.HTML == "" {
		t.Fatal(p.Review)
	}
	if data, err := os.ReadFile(name); err != nil || string(data) != "{}" {
		t.Fatal("overwrote damaged record")
	}
}

func TestReviewStaleTokensAndClear(t *testing.T) {
	dir, path := t.TempDir(), filepath.Join(t.TempDir(), "a.md")
	saveNote(t, path, "A")
	a, b := reviewApp(t, dir, path), reviewApp(t, dir, path)
	first := a.LoadMarkdown()
	saveNote(t, path, "B")
	stale := begin(t, b, "A", "B")
	current := begin(t, b, "A", "B")
	if _, err := b.MarkReviewed(stale.Token); err == nil {
		t.Fatal("accepted superseded token")
	}
	if err := a.ClearBaseline(first.Review.Epoch, first.Review.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err := b.MarkReviewed(current.Token); err == nil {
		t.Fatal("resurrected cleared baseline")
	}
	saveNote(t, path, "C")
	begin(t, reviewApp(t, dir, path), "C", "C")
}

func TestReviewInvalidSwitch(t *testing.T) {
	dir := physicalTempDir(t)
	old, bad := filepath.Join(dir, "old.md"), filepath.Join(dir, "bad.md")
	saveNote(t, old, "A")
	saveNote(t, bad, "\xff")
	a := reviewApp(t, t.TempDir(), old)
	pair := begin(t, a, "A", "A")
	if p := a.SetFile(bad); p.Error == "" || a.currentFilePath() != old {
		t.Fatal("invalid document replaced active review")
	}
	if _, err := a.MarkReviewed(pair.Token); err != nil {
		t.Fatal(err)
	}
}

func TestReviewDisabled(t *testing.T) {
	dir, path := t.TempDir(), filepath.Join(t.TempDir(), "a.md")
	saveNote(t, path, "A")
	a, err := NewApp(config{File: path})
	if err != nil {
		t.Fatal(err)
	}
	a.reviewDir = dir
	if p := a.LoadMarkdown(); p.Error != "" || p.Review != nil {
		t.Fatal(p)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
		t.Fatal("ordinary preview stored data")
	}
}

func TestReviewWithdrawalBetweenPolls(t *testing.T) {
	path := filepath.Join(t.TempDir(), "doc.md")
	a := reviewApp(t, t.TempDir(), path)
	saveNote(t, path, "A")
	a.LoadMarkdown()
	saveNote(t, path, "B")
	pair := begin(t, a, "A", "B")
	saveNote(t, path, "C")
	if status, err := a.MarkReviewed(pair.Token); err != nil || !status.Pending {
		t.Fatal(status, err)
	}
	saveNote(t, path, "B")
	var events []PreviewPayload
	emit := func(p PreviewPayload) { events = append(events, p) }
	a.refresh("", emit)
	a.refresh("", emit)
	if len(events) != 1 || events[0].Review.Pending {
		t.Fatal("expected exactly one pending reset", len(events))
	}
}

func TestReviewFailedConfirmationBetweenPolls(t *testing.T) {
	path := filepath.Join(t.TempDir(), "doc.md")
	a := reviewApp(t, t.TempDir(), path)
	saveNote(t, path, "A")
	p := a.LoadMarkdown()
	saveNote(t, path, "B")
	pair := begin(t, a, "A", "B")
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := a.MarkReviewed(pair.Token); err == nil {
		t.Fatal("accepted unreadable file")
	}
	if _, err := a.BeginReview(p.Review.Epoch); err == nil {
		t.Fatal("issued review from stale content")
	}
	saveNote(t, path, "C")
	if s, err := a.MarkReviewed(pair.Token); err != nil || !s.Pending || s.Error != "" {
		t.Fatal(s, err)
	}
	begin(t, a, "B", "C")
}
