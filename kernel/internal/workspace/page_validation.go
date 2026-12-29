package workspace

import (
	"encoding/json"
	"regexp"
	"unicode/utf16"
)

var pageDay = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)

// Mac's String.length counts UTF-16 code units. Check only the submitted
// fields so unrelated edits preserve existing and future settings.
func validPagePatch(patch map[string]any) bool {
	validID := func(id string, max int) bool { return id != "" && len(utf16.Encode([]rune(id))) <= max }
	validIDs := func(value any, count, width int) bool {
		var ids []string
		raw, err := json.Marshal(value)
		if err != nil || json.Unmarshal(raw, &ids) != nil || ids == nil || len(ids) > count {
			return false
		}
		for _, id := range ids {
			if !validID(id, width) {
				return false
			}
		}
		return true
	}
	for key, value := range patch {
		switch key {
		case "overdueRange":
			raw, err := json.Marshal(value)
			var dates map[string]string
			if err != nil || json.Unmarshal(raw, &dates) != nil || len(dates) != 2 {
				return false
			}
			from, hasFrom := dates["from"]
			through, hasThrough := dates["through"]
			if !hasFrom || !hasThrough || !validOverdueRange(from, through) {
				return false
			}
		case "projectFocusEnabled", "calendarFlaggedOnly", "scheduleFlaggedOnly", "overdueFlaggedOnly":
			if _, ok := value.(bool); !ok {
				return false
			}
		case "projectFocusIds", "habitProjectIds":
			if !validIDs(value, 1000, 128) {
				return false
			}
		case "collapsedCardIds":
			if !validIDs(value, 10000, 128) {
				return false
			}
		case "nowTodayCardIds":
			if !validIDs(value, 100, 128) {
				return false
			}
		case "nowBoardOrder":
			if !validIDs(value, 20, 64) {
				return false
			}
		case "nowBoardHeights":
			var heights map[string]float64
			raw, err := json.Marshal(value)
			if err != nil || json.Unmarshal(raw, &heights) != nil || heights == nil || len(heights) > 20 {
				return false
			}
			for id, h := range heights {
				if !validID(id, 64) || h < 160 || h > 10000 {
					return false
				}
			}
		case "nowTodayDate":
			if value != nil {
				if date, ok := value.(string); !ok || !pageDay.MatchString(date) {
					return false
				}
			}
		case "nowSkippedUntil":
			var skips map[string]string
			raw, err := json.Marshal(value)
			if err != nil || json.Unmarshal(raw, &skips) != nil || skips == nil || len(skips) > 1000 {
				return false
			}
			for id, stamp := range skips {
				if !validID(id, 128) || !validStatisticsTime(stamp) {
					return false
				}
			}
		case "nowPrimaryCardId":
			if value != nil {
				if id, ok := value.(string); !ok || !validID(id, 128) {
					return false
				}
			}
		case "nowPrimaryExpiresAt":
			if value != nil {
				if stamp, ok := value.(string); !ok || !validStatisticsTime(stamp) {
					return false
				}
			}
		}
	}
	return true
}
