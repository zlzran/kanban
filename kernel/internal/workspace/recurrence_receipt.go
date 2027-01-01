package workspace

import (
	"bytes"
	"encoding/json"
	"time"
)

// Immutable response templates preserve the exact original result across
// renames, schedule changes, deletion and retries. Never reconstruct a receipt
// from mutable rows. Mixed or noncanonical batches use the full legacy JSON.
type occurrenceReceipt struct {
	Version  int                `json:"occurrenceBatch"`
	More     bool               `json:"more"`
	Card     Card               `json:"template"`
	Event    ChangeEvent        `json:"eventTemplate"`
	Items    []occurrenceResult `json:"items,omitempty"`
	Step     int64              `json:"stepSeconds,omitempty"`
	EventIDs []string           `json:"eventIds,omitempty"`
}
type occurrenceResult struct {
	Trigger  string  `json:"at"`
	Sort     float64 `json:"sort"`
	Due      *string `json:"due,omitempty"`
	Sequence int64   `json:"seq"`
	EventID  string  `json:"event"`
}

// Version 2 is local to the command journal. Only use it if every byte
// of the public response is reproducible from immutable inputs. Store the
// actual event IDs, never regenerate IDs from the current rule or clock.
func receiptTime(raw string) (time.Time, string, error) {
	layout := time.RFC3339
	if len(raw) == 16 {
		layout = "2006-01-02T15:04"
	}
	t, err := time.Parse(layout, raw)
	return t, layout, err
}

func (b occurrenceReceipt) series() ([]occurrenceResult, error) {
	if b.Card.TriggerAt == nil || b.Card.GeneratedByRuleID == nil || len(b.Items) != 0 || len(b.EventIDs) < 3 || len(b.EventIDs) > 500 || b.Step <= 0 || b.Step > 366*86400 || b.EventIDs[0] != b.Event.EventID {
		return nil, ErrConflict
	}
	t, layout, err := receiptTime(*b.Card.TriggerAt)
	if err != nil {
		return nil, ErrConflict
	}
	var due time.Time
	var dueLayout string
	if b.Card.DueAt != nil {
		due, dueLayout, err = receiptTime(*b.Card.DueAt)
		if err != nil {
			return nil, ErrConflict
		}
	}
	delta := time.Duration(b.Step) * time.Second
	items := make([]occurrenceResult, len(b.EventIDs))
	for i, id := range b.EventIDs {
		if t.Year() > 9999 || due.Year() > 9999 {
			return nil, ErrConflict
		}
		items[i] = occurrenceResult{Trigger: t.Format(layout), Sort: b.Card.Sort + float64(i), Sequence: b.Event.Sequence + int64(i), EventID: id}
		if b.Card.DueAt != nil {
			value := due.Format(dueLayout)
			items[i].Due = &value
			due = due.Add(delta)
		}
		t = t.Add(delta)
	}
	return items, nil
}

func (b occurrenceReceipt) expand() (CardBatchMutationResult, error) {
	var out CardBatchMutationResult
	if b.Version == 2 {
		items, err := b.series()
		if err != nil {
			return out, err
		}
		b.Items = items
	} else if b.Version != 1 || b.Step != 0 || len(b.EventIDs) != 0 {
		return out, ErrConflict
	}
	if b.Card.GeneratedByRuleID == nil || len(b.Items) == 0 || len(b.Items) > 500 {
		return out, ErrConflict
	}
	out.HasMore = b.More
	for _, item := range b.Items {
		if item.Trigger == "" || item.EventID == "" || item.Sequence < 1 {
			return CardBatchMutationResult{}, ErrConflict
		}
		c, e := b.Card, b.Event
		c.ID = occurrenceID(*c.GeneratedByRuleID, item.Trigger)
		c.TriggerAt, c.Sort, c.DueAt = &item.Trigger, item.Sort, item.Due
		e.Sequence, e.EventID, e.EntityID = item.Sequence, item.EventID, c.ID
		out.Cards = append(out.Cards, c)
		out.Events = append(out.Events, e)
	}
	return out, nil
}
func decodeOccurrenceReceipt(raw []byte) (CardBatchMutationResult, error) {
	var b occurrenceReceipt
	if json.Unmarshal(raw, &b) != nil {
		return CardBatchMutationResult{}, ErrConflict
	}
	if b.Version != 0 {
		return b.expand()
	}
	var out CardBatchMutationResult
	if json.Unmarshal(raw, &out) != nil || out.Cards == nil || out.Events == nil {
		return CardBatchMutationResult{}, ErrConflict
	}
	return out, nil
}
func encodeOccurrenceReceipt(result CardBatchMutationResult) ([]byte, error) {
	full, err := json.Marshal(result)
	if err != nil || len(result.Cards) < 3 || len(result.Cards) != len(result.Events) {
		return full, err
	}
	b := occurrenceReceipt{Version: 1, More: result.HasMore, Card: result.Cards[0], Event: result.Events[0]}
	for i, c := range result.Cards {
		if c.TriggerAt == nil {
			return full, nil
		}
		e := result.Events[i]
		b.Items = append(b.Items, occurrenceResult{*c.TriggerAt, c.Sort, c.DueAt, e.Sequence, e.EventID})
	}
	first, _, e1 := receiptTime(b.Items[0].Trigger)
	second, _, e2 := receiptTime(b.Items[1].Trigger)
	if e1 == nil && e2 == nil {
		candidate := b
		candidate.Version = 2
		candidate.Items = nil
		candidate.Step = second.Unix() - first.Unix()
		for _, item := range b.Items {
			candidate.EventIDs = append(candidate.EventIDs, item.EventID)
		}
		if items, err := candidate.series(); err == nil && sameReceiptItems(items, b.Items) {
			b = candidate
		}
	}
	packed, err := json.Marshal(b)
	if err != nil || len(packed) >= len(full) {
		return full, nil
	}
	restored, err := decodeOccurrenceReceipt(packed)
	if err != nil {
		return full, nil
	}
	check, err := json.Marshal(restored)
	if err != nil || !bytes.Equal(full, check) {
		return full, nil
	}
	return packed, nil
}

func sameReceiptItems(a, b []occurrenceResult) bool {
	if len(a) != len(b) {
		return false
	}
	for i, x := range a {
		y := b[i]
		if x.Trigger != y.Trigger || x.Sort != y.Sort || x.Sequence != y.Sequence || x.EventID != y.EventID || (x.Due == nil) != (y.Due == nil) || x.Due != nil && *x.Due != *y.Due {
			return false
		}
	}
	return true
}
