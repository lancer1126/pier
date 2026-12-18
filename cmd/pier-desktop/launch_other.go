//go:build !windows

package main

import "os/exec"

func configureHiddenCmd(_ *exec.Cmd) {}
