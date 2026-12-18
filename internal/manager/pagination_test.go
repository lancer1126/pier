package manager

import (
	"context"
	"fmt"
	"testing"
	"time"

	"pier/internal/protocol"
	"pier/internal/provider"
)

func makeTurnsMessages(turnCount int) []protocol.ChatMessage {
	var msgs []protocol.ChatMessage
	for t := 0; t < turnCount; t++ {
		msgs = append(msgs,
			protocol.ChatMessage{
				ID:      fmt.Sprintf("u-%d", t),
				Role:    "user",
				Content: []protocol.ContentPart{{Type: "text", Text: fmt.Sprintf("第 %d 轮提问内容", t+1)}},
			},
			protocol.ChatMessage{
				ID:   fmt.Sprintf("a-%d", t),
				Role: "assistant",
				Content: []protocol.ContentPart{
					{Type: "toolCall", ID: fmt.Sprintf("tc-%d", t), Name: "read", Arguments: map[string]any{"path": "a.go"}},
				},
			},
			protocol.ChatMessage{
				ID:         fmt.Sprintf("tr-%d", t),
				Role:       "toolResult",
				ToolCallID: fmt.Sprintf("tc-%d", t),
				ToolName:   "read",
				Result:     "file contents",
			},
			protocol.ChatMessage{
				ID:      fmt.Sprintf("a2-%d", t),
				Role:    "assistant",
				Content: []protocol.ContentPart{{Type: "text", Text: fmt.Sprintf("第 %d 轮回复", t+1)}},
			},
		)
	}
	return msgs
}

func TestSliceMessagesPageAndTurnAlignment(t *testing.T) {
	// 12 turns * 4 messages = 48 messages.
	msgs := makeTurnsMessages(12)

	// Tail page with limit 10 should align back to a clean user turn boundary.
	p1 := SliceMessagesPage(msgs, -1, 10, -1)
	if p1.TotalMessages != 48 {
		t.Fatalf("expected total 48, got %d", p1.TotalMessages)
	}
	if len(p1.Turns) != 12 {
		t.Fatalf("expected 12 full turns, got %d", len(p1.Turns))
	}
	if !p1.HasMore {
		t.Fatalf("expected hasMore=true")
	}
	if p1.Messages[0].Role != "user" {
		t.Fatalf("expected page to start on user turn boundary, got %s", p1.Messages[0].Role)
	}
	if p1.EndIndex != 48 {
		t.Fatalf("expected endIndex=48, got %d", p1.EndIndex)
	}

	// Next upward page ends exactly where p1 started.
	p2 := SliceMessagesPage(msgs, p1.StartIndex, 10, -1)
	if p2.EndIndex != p1.StartIndex {
		t.Fatalf("expected contiguous endIndex=%d, got %d", p1.StartIndex, p2.EndIndex)
	}
	if p2.Messages[0].Role != "user" {
		t.Fatalf("expected p2 to start on user turn boundary, got %s", p2.Messages[0].Role)
	}

	// Jump to turn 1 (messageIndex 4) from p2.StartIndex.
	jump := SliceMessagesPage(msgs, p2.StartIndex, 10, p1.Turns[1].MessageIndex)
	if jump.StartIndex != 4 || jump.EndIndex != p2.StartIndex {
		t.Fatalf("unexpected jump slice [%d, %d), expected [4, %d)", jump.StartIndex, jump.EndIndex, p2.StartIndex)
	}
	if !jump.HasMore {
		t.Fatalf("expected hasMore=true when startIndex=4")
	}
	if jump.Messages[0].ID != "u-1" {
		t.Fatalf("expected first jumped message to be u-1, got %s", jump.Messages[0].ID)
	}

	// Final page down to 0.
	head := SliceMessagesPage(msgs, jump.StartIndex, 10, -1)
	if head.StartIndex != 0 || head.HasMore {
		t.Fatalf("expected head page [0, 4) hasMore=false, got start=%d hasMore=%v", head.StartIndex, head.HasMore)
	}

	// Out-of-bounds / boundary fromIndex must never panic and must return an empty tail slice.
	atEnd := SliceMessagesPage(msgs, -1, 10, len(msgs))
	if atEnd.StartIndex != len(msgs) || atEnd.EndIndex != len(msgs) || len(atEnd.Messages) != 0 {
		t.Fatalf("unexpected boundary slice at fromIndex==total: %+v", atEnd)
	}
	pastEnd := SliceMessagesPage(msgs, -1, 10, len(msgs)+25)
	if pastEnd.StartIndex != len(msgs) || pastEnd.EndIndex != len(msgs) || len(pastEnd.Messages) != 0 {
		t.Fatalf("unexpected slice at fromIndex>total: %+v", pastEnd)
	}
}

type slowDiskProvider struct {
	fakeProvider
	diskMsgs   []protocol.ChatMessage
	startGate  chan struct{}
	startDelay time.Duration
}

func (p *slowDiskProvider) ReadSessionFile(_ string) ([]protocol.ChatMessage, error) {
	out := make([]protocol.ChatMessage, len(p.diskMsgs))
	copy(out, p.diskMsgs)
	return out, nil
}

func (p *slowDiskProvider) StartSession(ctx context.Context, input provider.StartSessionInput) (provider.RuntimeSession, error) {
	if p.startGate != nil {
		select {
		case <-p.startGate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	} else if p.startDelay > 0 {
		select {
		case <-time.After(p.startDelay):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return p.fakeProvider.StartSession(ctx, input)
}

func TestOpenSessionInstantDiskReadAndAsyncHydration(t *testing.T) {
	msgs := makeTurnsMessages(10) // 40 messages
	gate := make(chan struct{})
	sp := &slowDiskProvider{
		diskMsgs:  msgs,
		startGate: gate,
	}
	mgr := New(Config{}, sp)
	defer mgr.Shutdown()

	start := time.Now()
	snap, err := mgr.OpenSession(context.Background(), protocol.OpenSessionRequest{
		Cwd:         "/work",
		SessionFile: "/work/history.jsonl",
	})
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 200*time.Millisecond {
		t.Fatalf("expected instant disk open, took %v", time.Since(start))
	}
	if !snap.State.Hydrating {
		t.Fatalf("expected hydrating=true while subprocess is gated")
	}
	if snap.TotalMessages != 40 || !snap.HasMore || len(snap.Turns) != 10 {
		t.Fatalf("unexpected initial paged snapshot: total=%d hasMore=%v turns=%d", snap.TotalMessages, snap.HasMore, len(snap.Turns))
	}

	// Pagination works immediately while still hydrating.
	older, err := mgr.GetSessionMessages(snap.State.SessionID, snap.StartIndex, 12, -1)
	if err != nil {
		t.Fatalf("GetSessionMessages while hydrating failed: %v", err)
	}
	if older.EndIndex != snap.StartIndex || len(older.Messages) == 0 {
		t.Fatalf("unexpected older page: %+v", older)
	}

	// Subscribe and wait for async state_changed when gate releases.
	stateCh := make(chan protocol.ServerEvent, 4)
	_, unsub, err := mgr.Subscribe(snap.State.SessionID, func(ev protocol.ServerEvent) {
		if ev.Type == "state_changed" {
			stateCh <- ev
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer unsub()

	// Issue a Prompt concurrently while still hydrating — it must wait cleanly and succeed once ready.
	promptErrCh := make(chan error, 1)
	go func() {
		promptErrCh <- mgr.Prompt(context.Background(), snap.State.SessionID, "hello after hydrate", nil)
	}()

	close(gate)

	select {
	case ev := <-stateCh:
		if ev.State == nil || ev.State.Hydrating {
			t.Fatalf("expected state_changed with hydrating=false, got %+v", ev.State)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for hydrated state_changed event")
	}

	select {
	case err := <-promptErrCh:
		if err != nil {
			t.Fatalf("queued Prompt failed: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for queued Prompt")
	}
}

func TestCloseSessionDuringAsyncHydrationDoesNotLeakRuntime(t *testing.T) {
	gate := make(chan struct{})
	sp := &slowDiskProvider{
		diskMsgs:  makeTurnsMessages(2),
		startGate: gate,
	}
	mgr := New(Config{}, sp)
	defer mgr.Shutdown()

	snap, err := mgr.OpenSession(context.Background(), protocol.OpenSessionRequest{
		Cwd:         "/work",
		SessionFile: "/work/cancel.jsonl",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.CloseSession(snap.State.SessionID); err != nil {
		t.Fatalf("CloseSession during hydration failed: %v", err)
	}
	close(gate)
	time.Sleep(50 * time.Millisecond)

	if len(mgr.ListActive()) != 0 {
		t.Fatalf("expected 0 active sessions after close")
	}
}
