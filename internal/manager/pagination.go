package manager

import (
	"fmt"
	"strings"

	"pier/internal/protocol"
)

// DefaultPageLimit is the default number of messages returned in one history page.
const DefaultPageLimit = 24

const maxTurnAlignScan = 40

// BuildTurnSummaries builds a lightweight full-session turn index (one entry per user message)
// so the frontend can render all left-edge minimap dots without transferring full history.
func BuildTurnSummaries(messages []protocol.ChatMessage) []protocol.TurnSummary {
	var turns []protocol.TurnSummary
	for i, msg := range messages {
		if msg.Role != "user" {
			continue
		}
		preview := extractUserPreview(msg, len(turns)+1)
		replyPreview := ""
		ts := msg.Timestamp
		for j := i + 1; j < len(messages); j++ {
			if messages[j].Role == "user" {
				break
			}
			if messages[j].Role == "assistant" {
				if p := extractAssistantPreview(messages[j]); p != "" {
					replyPreview = p
				}
				if ts == 0 && messages[j].Timestamp > 0 {
					ts = messages[j].Timestamp
				}
			}
		}
		turns = append(turns, protocol.TurnSummary{
			Index:        len(turns),
			MessageIndex: i,
			MessageID:    msg.ID,
			Preview:      preview,
			ReplyPreview: replyPreview,
			Timestamp:    ts,
		})
	}
	return turns
}

func extractAssistantPreview(msg protocol.ChatMessage) string {
	var b strings.Builder
	for _, part := range msg.Content {
		if part.Type != "text" || part.Text == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(part.Text)
	}
	text := strings.Join(strings.Fields(b.String()), " ")
	if text == "" {
		return ""
	}
	runes := []rune(text)
	if len(runes) > 120 {
		return string(runes[:120])
	}
	return text
}

func extractUserPreview(msg protocol.ChatMessage, oneBasedTurn int) string {
	var b strings.Builder
	for _, part := range msg.Content {
		if part.Type != "text" || part.Text == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(part.Text)
	}
	text := strings.Join(strings.Fields(b.String()), " ")
	if text == "" {
		return fmt.Sprintf("第 %d 轮", oneBasedTurn)
	}
	runes := []rune(text)
	if len(runes) > 60 {
		return string(runes[:60])
	}
	return text
}

// SliceMessagesPage slices a contiguous page [start, end) from messages.
//
//   - before < 0 defaults to len(messages) (tail page).
//   - fromIndex >= 0 requests all messages from fromIndex up to before (used for jumping to an earlier turn dot).
//   - Otherwise up to limit messages ending at before are returned, aligned backward to a clean turn/tool boundary
//     so neither a user turn nor a toolCall/toolResult pair is split across pages.
func SliceMessagesPage(messages []protocol.ChatMessage, before, limit, fromIndex int) protocol.SessionMessagesResponse {
	total := len(messages)
	turns := BuildTurnSummaries(messages)

	end := total
	if before >= 0 && before < end {
		end = before
	}

	if end == 0 {
		return protocol.SessionMessagesResponse{
			Messages:      []protocol.ChatMessage{},
			StartIndex:    0,
			EndIndex:      0,
			TotalMessages: total,
			HasMore:       false,
			Turns:         turns,
		}
	}

	if limit <= 0 {
		limit = DefaultPageLimit
	}

	var start int
	if fromIndex >= 0 {
		start = fromIndex
		if start > end {
			start = end
		}
		if start >= total {
			start = total
		} else {
			// Ensure we never start on an orphaned toolResult even if a caller passes a raw index.
			start = alignPastOrphanToolResult(messages, start)
		}
	} else {
		start = end - limit
		if start < 0 {
			start = 0
		}
		start = alignStartToTurnBoundary(messages, start)
	}

	page := make([]protocol.ChatMessage, end-start)
	copy(page, messages[start:end])

	return protocol.SessionMessagesResponse{
		Messages:      page,
		StartIndex:    start,
		EndIndex:      end,
		TotalMessages: total,
		HasMore:       start > 0,
		Turns:         turns,
	}
}

func alignStartToTurnBoundary(messages []protocol.ChatMessage, start int) int {
	if start <= 0 {
		return 0
	}
	// First prefer snapping back to the nearest preceding user message within a bounded window
	// so each page begins cleanly on a turn boundary.
	floor := start - maxTurnAlignScan
	if floor < 0 {
		floor = 0
	}
	for i := start; i >= floor; i-- {
		if messages[i].Role == "user" {
			return i
		}
	}
	// Fallback for unusually tool-heavy single turns: at minimum do not split a toolResult from its assistant toolCall.
	return alignPastOrphanToolResult(messages, start)
}

func alignPastOrphanToolResult(messages []protocol.ChatMessage, start int) int {
	if start >= len(messages) {
		return len(messages)
	}
	for start > 0 && messages[start].Role == "toolResult" {
		start--
	}
	return start
}
