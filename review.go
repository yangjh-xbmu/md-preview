package main

import (
	"crypto/rand"
	"errors"
)

type ReviewStatus struct {
	Epoch    string `json:"epoch"`
	Revision string `json:"revision"`
	Pending  bool   `json:"pending"`
	Updated  bool   `json:"updated"`
	Cleared  bool   `json:"cleared"`
	Error    string `json:"error,omitempty"`
}

type ReviewPair struct {
	BaselineBlocks   []ReviewBlock   `json:"baselineBlocks"`
	ShownBlocks      []ReviewBlock   `json:"shownBlocks"`
	BaselineHeadings []ReviewHeading `json:"baselineHeadings"`
	ShownHeadings    []ReviewHeading `json:"shownHeadings"`
	Baseline         string          `json:"baseline"`
	Shown            string          `json:"shown"`
	Token            string          `json:"token"`
}

// All session access is serialized with preview publication by stateMu.
type reviewSession struct {
	path, epoch, latest   string
	base                  baseline
	shown, token          string
	readError, storeError string
}

func (s *reviewSession) status() ReviewStatus {
	result := ReviewStatus{Epoch: s.epoch, Revision: s.base.Revision, Cleared: s.base.Cleared, Error: s.storeError}
	if s.readError != "" {
		result.Error = s.readError
	}
	result.Pending = !result.Cleared && s.base.Revision != "" && s.latest != s.base.Source
	result.Updated = s.token != "" && s.latest != s.shown
	return result
}

func (a *App) observeReview(p *PreviewPayload, open bool) {
	s := &a.review
	if p.Error != "" {
		s.readError = p.Error
	} else {
		if open || s.path != p.FilePath {
			*s = reviewSession{path: p.FilePath, epoch: rand.Text()}
			base, err := updateBaseline(a.reviewDir, s.path, "", p.source, false)
			if err != nil {
				s.storeError = err.Error()
			} else {
				s.base = base
			}
		}
		s.latest = p.source
		s.readError = ""
	}
	status := s.status()
	p.Review = &status
}

// ReviewSources maps reading markers without issuing a review token.
func (a *App) ReviewSources(epoch string) (ReviewPair, error) {
	a.stateMu.Lock()
	defer a.stateMu.Unlock()
	s := &a.review
	if epoch == "" || epoch != s.epoch || !s.status().Pending || s.readError != "" {
		return ReviewPair{}, errors.New("review unavailable")
	}
	return a.reviewPair(s.base.Source, s.latest, ""), nil
}

func (a *App) BeginReview(epoch string) (ReviewPair, error) {
	a.stateMu.Lock()
	defer a.stateMu.Unlock()
	s := &a.review
	if epoch == "" || epoch != s.epoch || s.base.Revision == "" || s.base.Cleared || s.readError != "" {
		return ReviewPair{}, errors.New("review unavailable; check the current document and baseline")
	}
	s.shown, s.token = s.latest, rand.Text()
	return a.reviewPair(s.base.Source, s.shown, s.token), nil
}

func (a *App) reviewPair(baseline, shown, token string) ReviewPair {
	pair := ReviewPair{Baseline: baseline, Shown: shown, Token: token}
	pair.BaselineHeadings, pair.BaselineBlocks = a.reviewDocument(pair.Baseline)
	pair.ShownHeadings, pair.ShownBlocks = a.reviewDocument(pair.Shown)
	return pair
}

func (a *App) MarkReviewed(token string) (ReviewStatus, error) {
	a.stateMu.Lock()
	defer a.stateMu.Unlock()
	s := &a.review
	if token == "" || token != s.token {
		return s.status(), errors.New("review expired")
	}
	// Catch saves between watcher ticks without marking an unseen version read.
	p, _ := a.renderMarkdownPayload(s.path, false)
	if p.Error != "" {
		s.readError = p.Error
		return s.status(), errors.New(p.Error)
	}
	s.readError = ""
	s.latest = p.source
	next, err := updateBaseline(a.reviewDir, s.path, s.base.Revision, s.shown, false)
	if err != nil {
		return s.status(), err
	}
	s.base = next
	s.token, s.shown = "", ""
	return s.status(), nil
}

func (a *App) EndReview(token string) error {
	a.stateMu.Lock()
	defer a.stateMu.Unlock()
	s := &a.review
	if token == "" || token != s.token {
		return errors.New("review expired")
	}
	s.token, s.shown = "", ""
	return nil
}

func (a *App) ClearBaseline(epoch, revision string) error {
	a.stateMu.Lock()
	defer a.stateMu.Unlock()
	s := &a.review
	if epoch == "" || epoch != s.epoch || revision == "" || revision != s.base.Revision || s.base.Cleared {
		return errors.New("review baseline expired")
	}
	next, err := updateBaseline(a.reviewDir, s.path, revision, "", true)
	if err != nil {
		return err
	}
	s.base = next
	s.token, s.shown = "", ""
	return nil
}
