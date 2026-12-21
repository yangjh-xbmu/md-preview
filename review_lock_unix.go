//go:build darwin || linux

package main

import (
	"golang.org/x/sys/unix"
	"os"
)

func lockPreviewFile(f *os.File, shared bool) error {
	mode := unix.LOCK_EX
	if shared {
		mode = unix.LOCK_SH
	}
	return unix.Flock(int(f.Fd()), mode|unix.LOCK_NB)
}
