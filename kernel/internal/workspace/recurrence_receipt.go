package workspace

import (
	"bytes"
	"encoding/json"
)

// Immutable response templates preserve the exact original result across
// renames, schedule changes, deletion and retries. Never reconstruct a receipt
// from mutable rows. Mixed or noncanonical batches use the full legacy JSON.
type occurrenceReceipt struct {
	Version int                `json:"occurrenceBatch"`
	More    bool               `json:"more"`
	Card    Card               `json:"template"`
	Event   ChangeEvent        `json:"eventTemplate"`
	Items   []occurrenceResult `json:"items"`
}
type occurrenceResult struct {
	Trigger  string  `json:"at"`
	Sort     float64 `json:"sort"`
	Due      *string `json:"due,omitempty"`
	Sequence int64   `json:"seq"`
	EventID  string  `json:"event"`
}

func (b occurrenceReceipt) expand() (CardBatchMutationResult, error) {
	var out CardBatchMutationResult
	if b.Version != 1 || b.Card.GeneratedByRuleID == nil || len(b.Items) == 0 || len(b.Items) > 500 {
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
