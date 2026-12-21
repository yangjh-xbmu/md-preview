//go:build !darwin

package main

import "errors"

func (a *App) installMacUpdate(string, []byte, func() error) error {
	return errors.New("macOS update unavailable")
}
func signalMacUpdateReady() {}

func launchMacUpdate(string, []string, string) error { return errors.New("macOS only") }
