//go:build !darwin

package main

import "errors"

func (a *App) installMacUpdate(string) error { return errors.New("macOS update unavailable") }
func signalMacUpdateReady()                  {}
