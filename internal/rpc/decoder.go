package rpc

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

const (
	// DefaultMaxFrameBytes caps a single JSONL line to prevent OOM.
	DefaultMaxFrameBytes = 16 * 1024 * 1024
	// MaxReassembledFrameBytes caps total size of an rpc_chunk assembly.
	MaxReassembledFrameBytes = 64 * 1024 * 1024
)

var (
	// ErrFrameTooLarge is returned when a single JSONL line exceeds MaxFrameBytes.
	ErrFrameTooLarge = errors.New("jsonl frame exceeds maximum line size")
	// ErrInvalidChunk is returned when an rpc_chunk frame is malformed, out of order, or inconsistent.
	ErrInvalidChunk = errors.New("invalid rpc_chunk frame")
)

type chunkAssembly struct {
	id         string
	count      int
	byteLength int
	nextIndex  int
	buf        bytes.Buffer
}

// FrameDecoder reads strict LF-delimited JSONL frames with OOM protection
// and transparent rpc_chunk reassembly.
type FrameDecoder struct {
	r             *bufio.Reader
	maxFrameBytes int
	assembly      *chunkAssembly
}

// NewFrameDecoder creates a FrameDecoder reading from r.
func NewFrameDecoder(r io.Reader, maxFrameBytes int) *FrameDecoder {
	if maxFrameBytes <= 0 {
		maxFrameBytes = DefaultMaxFrameBytes
	}
	return &FrameDecoder{
		r:             bufio.NewReaderSize(r, 64*1024),
		maxFrameBytes: maxFrameBytes,
	}
}

// Next returns the next complete JSON payload (excluding trailing '\n').
// Empty/whitespace-only lines are skipped. If a single line exceeds maxFrameBytes,
// the rest of that line up to '\n' is drained and ErrFrameTooLarge is returned;
// subsequent calls can continue reading following lines.
func (d *FrameDecoder) Next() ([]byte, error) {
	for {
		line, err := d.readLineLF()
		if err != nil {
			return nil, err
		}
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		frame, ready, err := d.maybeReassemble(line)
		if err != nil {
			return nil, err
		}
		if ready {
			return frame, nil
		}
	}
}

func (d *FrameDecoder) readLineLF() ([]byte, error) {
	var buf []byte
	overflow := false
	for {
		frag, err := d.r.ReadSlice('\n')
		if !overflow {
			// Allow +1 byte for trailing '\n' before trimming it.
			if len(buf)+len(frag) > d.maxFrameBytes+1 {
				overflow = true
				buf = nil
			} else {
				buf = append(buf, frag...)
			}
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if overflow {
			if err != nil && !errors.Is(err, io.EOF) {
				return nil, err
			}
			return nil, fmt.Errorf("%w (%d bytes)", ErrFrameTooLarge, d.maxFrameBytes)
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				if len(buf) == 0 {
					return nil, io.EOF
				}
				if len(buf) > d.maxFrameBytes {
					return nil, fmt.Errorf("%w (%d bytes)", ErrFrameTooLarge, d.maxFrameBytes)
				}
				return buf, nil
			}
			return nil, err
		}
		// Strip only '\n'; never treat '\r' as a frame delimiter.
		buf = bytes.TrimSuffix(buf, []byte{'\n'})
		if len(buf) > d.maxFrameBytes {
			return nil, fmt.Errorf("%w (%d bytes)", ErrFrameTooLarge, d.maxFrameBytes)
		}
		return buf, nil
	}
}

type rpcChunkEnvelope struct {
	Type       string `json:"type"`
	ChunkID    string `json:"chunkId"`
	Index      int    `json:"index"`
	Count      int    `json:"count"`
	ByteLength int    `json:"byteLength"`
	Data       string `json:"data"`
}

func (d *FrameDecoder) maybeReassemble(line []byte) ([]byte, bool, error) {
	var env rpcChunkEnvelope
	if err := json.Unmarshal(line, &env); err != nil || env.Type != "rpc_chunk" {
		return line, true, nil
	}

	reset := func(msg string) ([]byte, bool, error) {
		d.assembly = nil
		return nil, false, fmt.Errorf("%w: %s", ErrInvalidChunk, msg)
	}

	if env.ChunkID == "" || len(env.ChunkID) > 128 ||
		env.Count < 2 || env.Index < 0 || env.Index >= env.Count ||
		env.ByteLength <= 0 || env.ByteLength > MaxReassembledFrameBytes ||
		env.Data == "" {
		return reset("malformed chunk header")
	}

	decoded, err := base64.StdEncoding.DecodeString(env.Data)
	if err != nil {
		return reset("invalid base64 payload")
	}

	if d.assembly == nil {
		if env.Index != 0 {
			return reset("out-of-order first chunk")
		}
		d.assembly = &chunkAssembly{
			id:         env.ChunkID,
			count:      env.Count,
			byteLength: env.ByteLength,
		}
	}

	a := d.assembly
	if a.id != env.ChunkID || a.count != env.Count || a.byteLength != env.ByteLength || env.Index != a.nextIndex {
		return reset("inconsistent or out-of-order chunk sequence")
	}
	if a.buf.Len()+len(decoded) > a.byteLength || a.buf.Len()+len(decoded) > MaxReassembledFrameBytes {
		return reset("chunk payload exceeds declared or max byteLength")
	}
	a.buf.Write(decoded)
	a.nextIndex++

	if a.nextIndex < a.count {
		return nil, false, nil
	}
	out := append([]byte(nil), a.buf.Bytes()...)
	expected := a.byteLength
	d.assembly = nil
	if len(out) != expected {
		return nil, false, fmt.Errorf("%w: byteLength mismatch (got %d, want %d)", ErrInvalidChunk, len(out), expected)
	}
	return out, true, nil
}
