//go:build !windows && (!darwin || !cgo)

package main

import "net/url"

func systemUpdateProxy(*url.URL) (string, bool) { return "", false }
