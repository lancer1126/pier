package pi

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"

	"pier/internal/protocol"
)

type transcriptRecord struct {
	Type     string         `json:"type"`
	Version  int            `json:"version"`
	ID       string         `json:"id"`
	HasParID bool           `json:"-"`
	ParentID *string        `json:"parentId"`
	Message  map[string]any `json:"message"`
	Raw      map[string]any `json:"-"`
}

// ReadTranscriptFile reads a persisted Pi .jsonl file and reconstructs the active branch messages.
func ReadTranscriptFile(path string) ([]protocol.ChatMessage, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return ReadTranscript(f)
}

// ReadTranscript parses a Pi .jsonl transcript stream and returns displayable ChatMessages on the active branch.
func ReadTranscript(r io.Reader) ([]protocol.ChatMessage, error) {
	var records []transcriptRecord
	br := bufio.NewReaderSize(r, 64*1024)
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			rec, perr := parseTranscriptRecord(line)
			if perr != nil {
				return nil, perr
			}
			records = append(records, rec)
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return nil, err
		}
	}
	if len(records) == 0 || records[0].Type != "session" {
		return nil, errors.New("pi transcript is missing its session header")
	}
	header := records[0]
	body := records[1:]

	var branch []transcriptRecord
	if header.Version == 1 {
		branch = body
	} else {
		var err error
		branch, err = resolveActiveBranch(body)
		if err != nil {
			return nil, err
		}
	}

	messages := make([]protocol.ChatMessage, 0, len(branch))
	for _, entry := range branch {
		if entry.Type != "message" && entry.Type != "custom_message" {
			continue
		}
		var rawMsg map[string]any
		if entry.Type == "custom_message" {
			rawMsg = make(map[string]any, len(entry.Raw)+1)
			for k, v := range entry.Raw {
				rawMsg[k] = v
			}
			rawMsg["role"] = "custom"
		} else {
			rawMsg = entry.Message
		}
		msg, ok := convertPiMessage(rawMsg, entry.ID)
		if !ok {
			continue
		}
		messages = append(messages, msg)
	}
	return messages, nil
}

func parseTranscriptRecord(line []byte) (transcriptRecord, error) {
	var raw map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(line), &raw); err != nil {
		return transcriptRecord{}, fmt.Errorf("parse transcript jsonl: %w", err)
	}
	rec := transcriptRecord{
		Type: stringField(raw, "type"),
		ID:   stringField(raw, "id"),
		Raw:  raw,
	}
	if v, ok := raw["version"].(float64); ok {
		rec.Version = int(v)
	}
	if parVal, exists := raw["parentId"]; exists {
		rec.HasParID = true
		if s, ok := parVal.(string); ok && s != "" {
			rec.ParentID = &s
		}
	}
	if m, ok := raw["message"].(map[string]any); ok {
		rec.Message = m
	}
	return rec, nil
}

func resolveActiveBranch(records []transcriptRecord) ([]transcriptRecord, error) {
	byID := make(map[string]transcriptRecord, len(records))
	var tip *transcriptRecord
	for i, row := range records {
		// Automatic title entries without an ID do not participate in tree ancestry.
		if row.ID == "" && row.Type == "session_info" {
			continue
		}
		followsIDLessTitle := i > 0 && records[i-1].Type == "session_info" && records[i-1].ID == ""
		if row.ID == "" {
			return nil, errors.New("invalid pi transcript tree entry: missing id")
		}
		if _, dup := byID[row.ID]; dup {
			return nil, fmt.Errorf("invalid pi transcript tree entry: duplicate id %q", row.ID)
		}
		if !row.HasParID && row.Type != "model_change" && !followsIDLessTitle {
			return nil, fmt.Errorf("invalid pi transcript tree entry %q: missing parentId", row.ID)
		}
		r := row
		byID[r.ID] = r
		tip = &r
	}
	if tip == nil {
		return nil, nil
	}

	var branch []transcriptRecord
	seen := make(map[string]struct{}, len(byID))
	cur := tip
	for cur != nil {
		if _, exists := seen[cur.ID]; exists {
			return nil, fmt.Errorf("cycle in pi transcript ancestry at %q", cur.ID)
		}
		seen[cur.ID] = struct{}{}
		branch = append(branch, *cur)
		if cur.ParentID == nil {
			break
		}
		parent, ok := byID[*cur.ParentID]
		if !ok {
			return nil, fmt.Errorf("missing pi transcript ancestor %q", *cur.ParentID)
		}
		cur = &parent
	}
	// Reverse to chronological order.
	for i, j := 0, len(branch)-1; i < j; i, j = i+1, j-1 {
		branch[i], branch[j] = branch[j], branch[i]
	}
	return branch, nil
}

// convertPiMessage maps a Pi message object into protocol.ChatMessage.
// Returns ok=false for internal messages (system, branchSummary, compactionSummary).
func convertPiMessage(raw map[string]any, fallbackID string) (protocol.ChatMessage, bool) {
	if raw == nil {
		return protocol.ChatMessage{}, false
	}
	role := stringField(raw, "role")
	switch role {
	case "", "system", "branchSummary", "compactionSummary":
		return protocol.ChatMessage{}, false
	}

	msg := protocol.ChatMessage{
		ID:           firstNonEmpty(stringField(raw, "id"), fallbackID),
		Role:         role,
		Provider:     stringField(raw, "provider"),
		Model:        stringField(raw, "model"),
		StopReason:   stringField(raw, "stopReason"),
		ErrorMessage: stringField(raw, "errorMessage"),
	}
	if ts, ok := raw["timestamp"].(float64); ok {
		msg.Timestamp = int64(ts)
	}
	if u := convertPiUsage(raw["usage"]); u != nil {
		msg.Usage = u
	}

	switch role {
	case "user", "custom", "assistant":
		msg.Content = convertPiContent(raw["content"])
	case "toolResult":
		msg.ToolCallID = stringField(raw, "toolCallId")
		msg.ToolName = stringField(raw, "toolName")
		msg.Result = raw["content"]
		if msg.Result == nil {
			msg.Result = raw["result"]
		}
		if b, ok := raw["isError"].(bool); ok {
			msg.IsError = b
		}
	case "bashExecution":
		msg.Command = stringField(raw, "command")
		if out, ok := raw["output"].(string); ok {
			msg.Output = out
		}
		if ec, ok := raw["exitCode"].(float64); ok {
			v := int(ec)
			msg.ExitCode = &v
		}
		if c, ok := raw["cancelled"].(bool); ok {
			msg.Cancelled = c
		}
	}
	return msg, true
}

func convertPiContent(raw any) []protocol.ContentPart {
	switch v := raw.(type) {
	case string:
		if v == "" {
			return nil
		}
		return []protocol.ContentPart{{Type: "text", Text: v}}
	case []any:
		parts := make([]protocol.ContentPart, 0, len(v))
		for _, item := range v {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			pt := stringField(m, "type")
			switch pt {
			case "text":
				txt, _ := m["text"].(string)
				parts = append(parts, protocol.ContentPart{Type: "text", Text: txt})
			case "thinking":
				th, _ := m["thinking"].(string)
				parts = append(parts, protocol.ContentPart{Type: "thinking", Thinking: th})
			case "image":
				data, _ := m["data"].(string)
				mime, _ := m["mimeType"].(string)
				parts = append(parts, protocol.ContentPart{Type: "image", Data: data, MimeType: mime})
			case "toolCall":
				parts = append(parts, protocol.ContentPart{
					Type:      "toolCall",
					ID:        stringField(m, "id"),
					Name:      stringField(m, "name"),
					Arguments: m["arguments"],
				})
			}
		}
		return parts
	}
	return nil
}

func convertPiUsage(raw any) *protocol.MessageUsage {
	m, ok := raw.(map[string]any)
	if !ok || m == nil {
		return nil
	}
	int64Field := func(keys ...string) int64 {
		for _, k := range keys {
			if v, ok := m[k].(float64); ok && v > 0 {
				return int64(v)
			}
		}
		return 0
	}
	input := int64Field("input", "inputTokens", "input_tokens")
	output := int64Field("output", "outputTokens", "output_tokens")
	cacheRead := int64Field("cacheRead", "cache_read", "cacheReadInputTokens")
	cacheWrite := int64Field("cacheWrite", "cache_write", "cacheCreationInputTokens")
	total := int64Field("totalTokens", "total_tokens", "total")
	if total == 0 {
		total = input + output + cacheRead + cacheWrite
	}
	if total == 0 && input == 0 && output == 0 && cacheRead == 0 && cacheWrite == 0 {
		return nil
	}
	return &protocol.MessageUsage{
		Input:       input,
		Output:      output,
		CacheRead:   cacheRead,
		CacheWrite:  cacheWrite,
		TotalTokens: total,
	}
}
