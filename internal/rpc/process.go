package rpc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"syscall"
	"time"
)

const (
	// DefaultRequestTimeout is used for short control RPCs.
	DefaultRequestTimeout = 30 * time.Second
	// DefaultStopWorkTimeout is used for abort/clear_queue before escalating to SIGKILL.
	DefaultStopWorkTimeout = 5 * time.Second
	// NoTimeout disables request timeout (used for prompt and compact).
	NoTimeout time.Duration = 0
)

var (
	// ErrProcessClosed is returned when a request cannot complete because the process exited.
	ErrProcessClosed = errors.New("rpc process closed")
	// ErrStopTimedOut is returned when abort/clear_queue timed out and the process group was SIGKILLed.
	ErrStopTimedOut = errors.New("rpc stop command timed out; killed process group")
)

type rpcResponse struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Command string          `json:"command,omitempty"`
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data,omitempty"`
	Error   string          `json:"error,omitempty"`
}

// LaunchConfig configures starting an underlying JSONL RPC process.
type LaunchConfig struct {
	Command       string
	Args          []string
	Cwd           string
	Env           []string
	MaxFrameBytes int
	OnEvent       func(frame json.RawMessage)
	OnExit        func(err error, stopTimedOut bool)
	OnDecodeError func(err error)
}

// Process manages one JSONL RPC child process with process-group isolation.
type Process struct {
	cmd           *exec.Cmd
	stdin         io.WriteCloser
	writeMu       sync.Mutex
	mu            sync.Mutex
	seq           uint64
	pending       map[string]chan rpcResponse
	closed        bool
	stopTimedOut  bool
	exitErr       error
	done          chan struct{}
	stderrTail    *ringBuffer
	onEvent       func(json.RawMessage)
	onExit        func(error, bool)
	onDecodeError func(error)
	maxFrameBytes int
}

// Start launches a child process with Setpgid: true and starts its stdout frame reader.
func Start(cfg LaunchConfig) (*Process, error) {
	if cfg.Command == "" {
		return nil, errors.New("rpc command is required")
	}
	cmd := exec.Command(cfg.Command, cfg.Args...)
	if cfg.Cwd != "" {
		cmd.Dir = cfg.Cwd
	}
	if len(cfg.Env) > 0 {
		cmd.Env = cfg.Env
	} else {
		cmd.Env = os.Environ()
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("create stdin pipe: %w", err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("create stdout pipe: %w", err)
	}
	stderrTail := newRingBuffer(8192)
	cmd.Stderr = stderrTail

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start %s: %w", cfg.Command, err)
	}

	p := &Process{
		cmd:           cmd,
		stdin:         stdin,
		pending:       make(map[string]chan rpcResponse),
		done:          make(chan struct{}),
		stderrTail:    stderrTail,
		onEvent:       cfg.OnEvent,
		onExit:        cfg.OnExit,
		onDecodeError: cfg.OnDecodeError,
		maxFrameBytes: cfg.MaxFrameBytes,
	}

	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		p.readLoop(stdout)
	}()

	go func() {
		// Wait for stdout reader to drain before Wait() closes pipes.
		<-readDone
		waitErr := cmd.Wait()
		p.finish(waitErr)
	}()

	return p, nil
}

func (p *Process) readLoop(r io.Reader) {
	dec := NewFrameDecoder(r, p.maxFrameBytes)
	for {
		frame, err := dec.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			if p.onDecodeError != nil {
				p.onDecodeError(err)
			}
			if errors.Is(err, ErrFrameTooLarge) || errors.Is(err, ErrInvalidChunk) {
				continue
			}
			return
		}

		var peek struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}
		if err := json.Unmarshal(frame, &peek); err != nil {
			if p.onDecodeError != nil {
				p.onDecodeError(err)
			}
			continue
		}

		if peek.Type == "response" && peek.ID != "" {
			var resp rpcResponse
			if err := json.Unmarshal(frame, &resp); err == nil {
				p.resolvePending(resp)
				continue
			}
		}

		if p.onEvent != nil {
			// Copy slice so callers can retain it safely.
			cp := append(json.RawMessage(nil), frame...)
			p.onEvent(cp)
		}
	}
}

func (p *Process) resolvePending(resp rpcResponse) {
	p.mu.Lock()
	ch, ok := p.pending[resp.ID]
	if ok {
		delete(p.pending, resp.ID)
	}
	p.mu.Unlock()
	if ok {
		ch <- resp
		close(ch)
	}
}

func (p *Process) finish(waitErr error) {
	stderrMsg := string(bytes.TrimSpace(p.stderrTail.Bytes()))
	if waitErr != nil && stderrMsg != "" {
		waitErr = fmt.Errorf("%w (stderr: %s)", waitErr, stderrMsg)
	} else if waitErr == nil && stderrMsg != "" {
		waitErr = fmt.Errorf("process exited cleanly (stderr: %s)", stderrMsg)
	}

	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	p.exitErr = waitErr
	stopTimedOut := p.stopTimedOut
	pending := p.pending
	p.pending = make(map[string]chan rpcResponse)
	p.mu.Unlock()

	for _, ch := range pending {
		close(ch)
	}
	close(p.done)

	if p.onExit != nil {
		p.onExit(waitErr, stopTimedOut)
	}
}

// PID returns the OS process ID of the launched child process.
func (p *Process) PID() int {
	if p.cmd != nil && p.cmd.Process != nil {
		return p.cmd.Process.Pid
	}
	return 0
}

// Done returns a channel closed once the child process has exited.
func (p *Process) Done() <-chan struct{} {
	return p.done
}

// SendRaw writes a JSON payload followed by a single '\n' (strict LF, no '\r\n').
func (p *Process) SendRaw(payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal rpc payload: %w", err)
	}
	raw = append(raw, '\n')

	p.writeMu.Lock()
	defer p.writeMu.Unlock()

	p.mu.Lock()
	closed := p.closed
	p.mu.Unlock()
	if closed {
		return ErrProcessClosed
	}
	if _, err := p.stdin.Write(raw); err != nil {
		return fmt.Errorf("write rpc stdin: %w", err)
	}
	return nil
}

// Request sends a command with an auto-incrementing id and waits for its paired response.
// Passing timeout <= 0 disables timeout (NoTimeout); only ctx cancellation or process exit cancels.
func (p *Process) Request(ctx context.Context, cmd map[string]any, timeout time.Duration) (json.RawMessage, error) {
	p.mu.Lock()
	if p.closed {
		exitErr := p.exitErr
		p.mu.Unlock()
		if exitErr != nil {
			return nil, fmt.Errorf("%w: %v", ErrProcessClosed, exitErr)
		}
		return nil, ErrProcessClosed
	}
	p.seq++
	id := "req_" + strconv.FormatUint(p.seq, 10)
	ch := make(chan rpcResponse, 1)
	p.pending[id] = ch
	p.mu.Unlock()

	// Copy map to avoid mutating caller's map concurrently.
	wire := make(map[string]any, len(cmd)+1)
	for k, v := range cmd {
		wire[k] = v
	}
	wire["id"] = id

	if err := p.SendRaw(wire); err != nil {
		p.removePending(id)
		return nil, err
	}

	var timer <-chan time.Time
	var t *time.Timer
	if timeout > 0 {
		t = time.NewTimer(timeout)
		defer t.Stop()
		timer = t.C
	}

	select {
	case resp, ok := <-ch:
		if !ok {
			p.mu.Lock()
			exitErr := p.exitErr
			p.mu.Unlock()
			if exitErr != nil {
				return nil, fmt.Errorf("%w: %v", ErrProcessClosed, exitErr)
			}
			return nil, ErrProcessClosed
		}
		if !resp.Success {
			if resp.Error == "" {
				resp.Error = "rpc command failed"
			}
			return nil, errors.New(resp.Error)
		}
		return resp.Data, nil
	case <-timer:
		p.removePending(id)
		return nil, fmt.Errorf("rpc request %q timed out after %s", cmd["type"], timeout)
	case <-ctx.Done():
		p.removePending(id)
		return nil, ctx.Err()
	}
}

// StopWork sends a stop command (e.g. abort / clear_queue) with a short timeout.
// If the process does not respond before timeout, the entire process group is SIGKILLed.
func (p *Process) StopWork(ctx context.Context, cmd map[string]any, timeout time.Duration) error {
	if timeout <= 0 {
		timeout = DefaultStopWorkTimeout
	}
	_, err := p.Request(ctx, cmd, timeout)
	if err == nil {
		return nil
	}
	if errors.Is(err, ErrProcessClosed) {
		return nil
	}
	// Escalate to SIGKILL on the whole process group.
	p.mu.Lock()
	p.stopTimedOut = true
	p.mu.Unlock()
	p.KillGroup()
	select {
	case <-p.done:
	case <-time.After(2 * time.Second):
	}
	return fmt.Errorf("%w: %v", ErrStopTimedOut, err)
}

// KillGroup sends SIGKILL to the child's entire process group (-pgid).
func (p *Process) KillGroup() {
	pid := p.PID()
	if pid > 0 {
		_ = syscall.Kill(-pid, syscall.SIGKILL)
	}
}

// Close gracefully shuts down the child process group (stdin close + SIGTERM -> SIGKILL).
func (p *Process) Close() error {
	p.writeMu.Lock()
	_ = p.stdin.Close()
	p.writeMu.Unlock()

	pid := p.PID()
	if pid > 0 {
		_ = syscall.Kill(-pid, syscall.SIGTERM)
	}

	select {
	case <-p.done:
		return nil
	case <-time.After(2 * time.Second):
	}

	p.KillGroup()
	select {
	case <-p.done:
	case <-time.After(2 * time.Second):
	}
	return nil
}

func (p *Process) removePending(id string) {
	p.mu.Lock()
	delete(p.pending, id)
	p.mu.Unlock()
}

type ringBuffer struct {
	mu  sync.Mutex
	max int
	buf []byte
}

func newRingBuffer(max int) *ringBuffer {
	return &ringBuffer{max: max}
}

func (r *ringBuffer) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.buf = append(r.buf, p...)
	if len(r.buf) > r.max {
		r.buf = append([]byte(nil), r.buf[len(r.buf)-r.max:]...)
	}
	return len(p), nil
}

func (r *ringBuffer) Bytes() []byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]byte(nil), r.buf...)
}
