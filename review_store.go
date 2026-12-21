package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// A cleared record retains a fresh revision so old windows cannot resurrect it.
type baseline struct {
	Revision string `json:"revision"`
	Source   string `json:"source,omitempty"`
	Cleared  bool   `json:"cleared,omitempty"`
	Digest   string `json:"digest"`
}

func (b baseline) digest(key string) string {
	return sourceVersion([]byte(fmt.Sprintf("%s:%s:%t:%s", key, b.Revision, b.Cleared, b.Source)))
}

// An empty expected revision opens an existing baseline or initializes it.
func updateBaseline(dir, path, expected, source string, clear bool) (baseline, error) {
	if dir == "" {
		return baseline{}, errors.New("private review directory unavailable")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return baseline{}, err
	}
	key := sourceVersion([]byte(path))
	name := filepath.Join(dir, key+".json")
	lock, err := os.OpenFile(name+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return baseline{}, err
	}
	defer lock.Close()
	if err = lockPreviewFile(lock, false); err != nil {
		return baseline{}, fmt.Errorf("cannot lock review baseline: %w", err)
	}
	data, err := os.ReadFile(name)
	var old baseline
	switch {
	case err == nil:
		if err = json.Unmarshal(data, &old); err != nil || old.Revision == "" || old.Digest != old.digest(key) {
			return baseline{}, errors.New("cannot restore damaged review baseline")
		}
	case !errors.Is(err, os.ErrNotExist):
		return baseline{}, err
	}
	if expected == "" && old.Revision != "" && !old.Cleared {
		return old, nil
	}
	if expected != "" && old.Revision != expected {
		return baseline{}, errors.New("review baseline changed in another window; reopen the document")
	}
	next := baseline{Revision: rand.Text(), Source: source, Cleared: clear}
	next.Digest = next.digest(key)
	data, err = json.Marshal(next)
	if err != nil {
		return baseline{}, err
	}
	f, err := os.CreateTemp(dir, ".review-*")
	if err != nil {
		return baseline{}, err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return baseline{}, err
	}
	if err = os.Rename(f.Name(), name); err != nil {
		return baseline{}, err
	}
	return next, nil
}
