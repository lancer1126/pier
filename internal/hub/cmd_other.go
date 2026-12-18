//go:build !windows

package hub

import "os/exec"

func hideCmdWindow(_ *exec.Cmd) {}
