package main

import (
	"embed"
	"io/fs"
)

//go:embed all:embed
var embeddedDaemonFS embed.FS

func loadEmbeddedPierdGZ() []byte {
	data, err := fs.ReadFile(embeddedDaemonFS, "embed/pierd.gz")
	if err != nil || len(data) == 0 {
		return nil
	}
	return data
}
