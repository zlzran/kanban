package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

var habitDatePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

type HabitInput struct {
	Title       string  `json:"title"`
	Kind        string  `json:"kind"`
	TargetValue float64 `json:"targetValue"`
	Unit        string  `json:"unit"`
	Color       string  `json:"color"`
	Weekdays    []int   `json:"weekdays"`
	MonthDays   []int   `json:"monthDays"`
	StartDate   string  `json:"startDate"`
	EndDate     *string `json:"endDate"`
	ProjectID   *string `json:"projectId"`
}

type Habit struct {
	ID            string  `json:"id"`
	Title         string  `json:"title"`
	Kind          string  `json:"kind"`
	TargetValue   float64 `json:"targetValue"`
	Unit          string  `json:"unit"`
	Color         string  `json:"color"`
	Weekdays      []int   `json:"weekdays"`
	MonthDays     []int   `json:"monthDays"`
	StartDate     string  `json:"startDate"`
	EndDate       *string `json:"endDate"`
	ProjectID     *string `json:"projectId"`
	ArchivedAt    *string `json:"archivedAt"`
	DeletedAt     *string `json:"deletedAt,omitempty"`
	CreatedAt     string  `json:"createdAt"`
	UpdatedAt     string  `json:"updatedAt"`
	RecordVersion int64   `json:"recordVersion"`
	SyncRevision  int64   `json:"syncRevision"`
}

type HabitWithStats struct {
	Habit
	CurrentStreak            int64   `json:"currentStreak"`
	LongestStreak            int64   `json:"longestStreak"`
	CompletionRate30         float64 `json:"completionRate30"`
	StatisticsPlannedDays    int64   `json:"statisticsPlannedDays"`
	StatisticsCompletedDays  int64   `json:"statisticsCompletedDays"`
	StatisticsCompletionRate float64 `json:"statisticsCompletionRate"`
	StatisticsTotalValue     float64 `json:"statisticsTotalValue"`
	StatisticsAverageValue   float64 `json:"statisticsAverageValue"`
}

type HabitCheckin struct {
	HabitID       string  `json:"habitId"`
	Date          string  `json:"date"`
	Value         float64 `json:"value"`
	Completed     bool    `json:"completed"`
	Note          string  `json:"note"`
	CompletedAt   *string `json:"completedAt"`
	UpdatedAt     string  `json:"updatedAt"`
	RecordVersion int64   `json:"recordVersion"`
	SyncRevision  int64   `json:"syncRevision"`
}

type HabitPage struct {
	Habits   []HabitWithStats `json:"habits"`
	Checkins []HabitCheckin   `json:"checkins"`
}

type HabitMutationResult struct {
	Habit Habit        `json:"habit"`
	Event *ChangeEvent `json:"event"`
}

type HabitCheckinMutationResult struct {
	Checkin HabitCheckin `json:"checkin"`
	Event   *ChangeEvent `json:"event"`
}

func (repository *Repository) LoadHabitPage(start, end, statisticsRange, statisticsEnd string) (HabitPage, error) {
	if !validHabitDate(start) || !validHabitDate(end) || start > end {
		return HabitPage{}, ErrInvalidTaskCard
	}
	if statisticsRange != "7d" && statisticsRange != "30d" && statisticsRange != "90d" && statisticsRange != "1y" {
		statisticsRange = "all"
	}
	if !validHabitDate(statisticsEnd) {
		statisticsEnd = end
	}
	rows, err := repository.db.Query(`SELECT id,title,kind,target_value,unit,color,weekdays_json,month_days_json,start_date,end_date,project_id,archived_at,deleted_at,created_at,updated_at,record_version,sync_revision FROM habits WHERE archived_at IS NULL AND deleted_at IS NULL ORDER BY created_at,id`)
	if err != nil {
		return HabitPage{}, err
	}
	habits := []Habit{}
	for rows.Next() {
		habit, scanErr := scanHabit(rows)
		if scanErr != nil {
			rows.Close()
			return HabitPage{}, scanErr
		}
		habits = append(habits, habit)
	}
	if err = rows.Close(); err != nil {
		return HabitPage{}, err
	}
	checkRows, err := repository.db.Query(`SELECT habit_id,date,value,completed,note,completed_at,updated_at,record_version,sync_revision FROM habit_checkins WHERE date BETWEEN ? AND ? ORDER BY date,habit_id`, start, end)
	if err != nil {
		return HabitPage{}, err
	}
	checkins := []HabitCheckin{}
	for checkRows.Next() {
		checkin, scanErr := scanHabitCheckin(checkRows)
		if scanErr != nil {
			checkRows.Close()
			return HabitPage{}, scanErr
		}
		checkins = append(checkins, checkin)
	}
	if err = checkRows.Close(); err != nil {
		return HabitPage{}, err
	}
	statisticsStart := habitStatisticsStart(statisticsEnd, statisticsRange)
	completedRows, err := repository.db.Query(`SELECT hc.habit_id,hc.date,hc.value,hc.completed FROM habit_checkins hc JOIN habits h ON h.id=hc.habit_id WHERE hc.date BETWEEN ? AND ? AND h.archived_at IS NULL AND h.deleted_at IS NULL ORDER BY hc.date`, statisticsStart, statisticsEnd)
	if err != nil {
		return HabitPage{}, err
	}
	completed := map[string]map[string]bool{}
	values := map[string]map[string]float64{}
	for completedRows.Next() {
		var habitID, date string
		var value float64
		var done bool
		if err = completedRows.Scan(&habitID, &date, &value, &done); err != nil {
			completedRows.Close()
			return HabitPage{}, err
		}
		if completed[habitID] == nil {
			completed[habitID] = map[string]bool{}
		}
		if values[habitID] == nil {
			values[habitID] = map[string]float64{}
		}
		values[habitID][date] = value
		if done {
			completed[habitID][date] = true
		}
	}
	_ = completedRows.Close()
	today := time.Now().Format("2006-01-02")
	result := HabitPage{Habits: make([]HabitWithStats, 0, len(habits)), Checkins: checkins}
	for _, habit := range habits {
		result.Habits = append(result.Habits, habitStats(habit, completed[habit.ID], values[habit.ID], today, statisticsRange, statisticsEnd))
	}
	return result, nil
}

func (repository *Repository) CreateHabit(commandID string, input HabitInput) (HabitMutationResult, error) {
	input, err := normalizeHabitInput(input)
	if !repository.writable {
		return HabitMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || err != nil {
		return HabitMutationResult{}, ErrInvalidTaskCard
	}
	return repository.habitCommand(commandID, func(tx *sql.Tx) (HabitMutationResult, error) {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		habit := Habit{ID: uuid.NewString(), Title: input.Title, Kind: input.Kind, TargetValue: input.TargetValue, Unit: input.Unit, Color: input.Color, Weekdays: input.Weekdays, MonthDays: input.MonthDays, StartDate: input.StartDate, EndDate: input.EndDate, ProjectID: input.ProjectID, CreatedAt: now, UpdatedAt: now, RecordVersion: 1}
		weekdays, _ := json.Marshal(habit.Weekdays)
		monthDays, _ := json.Marshal(habit.MonthDays)
		_, err := tx.Exec(`INSERT INTO habits(id,title,kind,target_value,unit,color,weekdays_json,month_days_json,start_date,end_date,project_id,record_version,sync_revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,0,?,?)`, habit.ID, habit.Title, habit.Kind, habit.TargetValue, habit.Unit, habit.Color, string(weekdays), string(monthDays), habit.StartDate, habit.EndDate, habit.ProjectID, now, now)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if err = enqueueGenericSync(tx, "habit", habit.ID, "upsert", habitSyncPayload(habit), 0, 1); err != nil {
			return HabitMutationResult{}, err
		}
		event, err := insertEvent(tx, commandID, "habit", habit.ID, "created", []string{"id", "title", "kind", "targetValue", "unit", "color", "weekdays", "startDate", "endDate", "projectId", "createdAt", "updatedAt"}, now)
		return HabitMutationResult{Habit: habit, Event: event}, err
	})
}

func (repository *Repository) UpdateHabit(commandID, id string, expectedVersion int64, input HabitInput) (HabitMutationResult, error) {
	input, err := normalizeHabitInput(input)
	if !repository.writable {
		return HabitMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || id == "" || expectedVersion < 1 || err != nil {
		return HabitMutationResult{}, ErrInvalidTaskCard
	}
	return repository.habitCommand(commandID, func(tx *sql.Tx) (HabitMutationResult, error) {
		current, err := readHabit(tx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return HabitMutationResult{}, ErrNotFound
		}
		if err != nil {
			return HabitMutationResult{}, err
		}
		if current.RecordVersion != expectedVersion {
			return HabitMutationResult{}, ErrConflict
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		weekdays, _ := json.Marshal(input.Weekdays)
		monthDays, _ := json.Marshal(input.MonthDays)
		result, err := tx.Exec(`UPDATE habits SET title=?,kind=?,target_value=?,unit=?,color=?,weekdays_json=?,month_days_json=?,start_date=?,end_date=?,project_id=?,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=? AND archived_at IS NULL AND deleted_at IS NULL`, input.Title, input.Kind, input.TargetValue, input.Unit, input.Color, string(weekdays), string(monthDays), input.StartDate, input.EndDate, input.ProjectID, now, id, expectedVersion)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if count, _ := result.RowsAffected(); count != 1 {
			return HabitMutationResult{}, ErrConflict
		}
		updated, err := readHabit(tx, id)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if err = enqueueGenericSync(tx, "habit", id, "patch", habitSyncPayload(updated), updated.SyncRevision, updated.RecordVersion); err != nil {
			return HabitMutationResult{}, err
		}
		event, err := insertEvent(tx, commandID, "habit", id, "updated", []string{"title", "kind", "targetValue", "unit", "color", "weekdays", "startDate", "endDate", "projectId"}, now)
		return HabitMutationResult{Habit: updated, Event: event}, err
	})
}

func (repository *Repository) SetHabitLifecycle(commandID, id string, expectedVersion int64, archived bool) (HabitMutationResult, error) {
	if !repository.writable {
		return HabitMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || id == "" || expectedVersion < 1 {
		return HabitMutationResult{}, ErrInvalidTaskCard
	}
	return repository.habitCommand(commandID, func(tx *sql.Tx) (HabitMutationResult, error) {
		current, err := readHabit(tx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return HabitMutationResult{}, ErrNotFound
		}
		if err != nil {
			return HabitMutationResult{}, err
		}
		if current.RecordVersion != expectedVersion {
			return HabitMutationResult{}, ErrConflict
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		var archivedAt, deletedAt any
		if archived {
			archivedAt = now
		} else {
			deletedAt = now
		}
		result, err := tx.Exec(`UPDATE habits SET archived_at=?,deleted_at=?,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=? AND archived_at IS NULL AND deleted_at IS NULL`, archivedAt, deletedAt, now, id, expectedVersion)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if count, _ := result.RowsAffected(); count != 1 {
			return HabitMutationResult{}, ErrConflict
		}
		updated, err := readHabit(tx, id)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if err = enqueueGenericSync(tx, "habit", id, "patch", map[string]any{"archivedAt": updated.ArchivedAt, "deletedAt": updated.DeletedAt, "updatedAt": updated.UpdatedAt}, updated.SyncRevision, updated.RecordVersion); err != nil {
			return HabitMutationResult{}, err
		}
		field := "deletedAt"
		if archived {
			field = "archivedAt"
		}
		event, err := insertEvent(tx, commandID, "habit", id, "updated", []string{field}, now)
		return HabitMutationResult{Habit: updated, Event: event}, err
	})
}

func (repository *Repository) RestoreHabit(commandID, id string, expectedVersion int64) (HabitMutationResult, error) {
	if !repository.writable || !validCommandID(commandID) || id == "" || expectedVersion < 1 {
		return HabitMutationResult{}, ErrInvalidTaskCard
	}
	return repository.habitCommand(commandID, func(tx *sql.Tx) (HabitMutationResult, error) {
		current, err := readHabit(tx, id)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if current.RecordVersion != expectedVersion || (current.ArchivedAt == nil && current.DeletedAt == nil) {
			return HabitMutationResult{}, ErrConflict
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		result, err := tx.Exec(`UPDATE habits SET archived_at=NULL,deleted_at=NULL,updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=?`, now, id, expectedVersion)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if count, _ := result.RowsAffected(); count != 1 {
			return HabitMutationResult{}, ErrConflict
		}
		updated, err := readHabit(tx, id)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if err = enqueueGenericSync(tx, "habit", id, "patch", map[string]any{"archivedAt": nil, "deletedAt": nil, "restoredAt": now}, updated.SyncRevision, updated.RecordVersion); err != nil {
			return HabitMutationResult{}, err
		}
		event, err := insertEvent(tx, commandID, "habit", id, "updated", []string{"archivedAt", "deletedAt"}, now)
		return HabitMutationResult{Habit: updated, Event: event}, err
	})
}

func (repository *Repository) PermanentlyDeleteHabit(commandID, id string, expectedVersion int64) (HabitMutationResult, error) {
	if !repository.writable || !validCommandID(commandID) || id == "" || expectedVersion < 1 {
		return HabitMutationResult{}, ErrInvalidTaskCard
	}
	return repository.habitCommand(commandID, func(tx *sql.Tx) (HabitMutationResult, error) {
		current, err := readHabit(tx, id)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if current.RecordVersion != expectedVersion || (current.ArchivedAt == nil && current.DeletedAt == nil) {
			return HabitMutationResult{}, ErrConflict
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if err = enqueueGenericSync(tx, "habit", id, "delete", map[string]any{"permanentlyDeleted": true, "deletedAt": now}, current.SyncRevision, current.RecordVersion+1); err != nil {
			return HabitMutationResult{}, err
		}
		event, err := insertEvent(tx, commandID, "habit", id, "deleted", []string{"*"}, now)
		if err != nil {
			return HabitMutationResult{}, err
		}
		result, err := tx.Exec(`DELETE FROM habits WHERE id=? AND record_version=?`, id, expectedVersion)
		if err != nil {
			return HabitMutationResult{}, err
		}
		if count, _ := result.RowsAffected(); count != 1 {
			return HabitMutationResult{}, ErrConflict
		}
		current.RecordVersion++
		return HabitMutationResult{Habit: current, Event: event}, nil
	})
}

func (repository *Repository) SetHabitCheckin(commandID, habitID, date string, value float64, note string) (HabitCheckinMutationResult, error) {
	if !repository.writable {
		return HabitCheckinMutationResult{}, ErrReadOnly
	}
	if !validCommandID(commandID) || habitID == "" || !validHabitDate(date) || math.IsNaN(value) || math.IsInf(value, 0) {
		return HabitCheckinMutationResult{}, ErrInvalidTaskCard
	}
	if value < 0 {
		value = 0
	}
	if len(note) > 500 {
		note = note[:500]
	}
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return HabitCheckinMutationResult{}, err
	}
	defer tx.Rollback()
	if stored, ok, err := storedHabitCheckinResult(tx, commandID); err != nil {
		return HabitCheckinMutationResult{}, err
	} else if ok {
		return stored, nil
	}
	habit, err := readHabit(tx, habitID)
	if errors.Is(err, sql.ErrNoRows) || habit.ArchivedAt != nil || habit.DeletedAt != nil {
		return HabitCheckinMutationResult{}, ErrNotFound
	}
	if err != nil {
		return HabitCheckinMutationResult{}, err
	}
	if !habitScheduled(habit, date) {
		return HabitCheckinMutationResult{}, ErrInvalidTaskCard
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	completed := value >= habit.TargetValue
	_, err = tx.Exec(`INSERT INTO habit_checkins(habit_id,date,value,completed,note,completed_at,updated_at,record_version,sync_revision) VALUES(?,?,?,?,?,?,?,1,0) ON CONFLICT(habit_id,date) DO UPDATE SET value=excluded.value,completed=excluded.completed,note=excluded.note,completed_at=CASE WHEN excluded.completed=1 THEN COALESCE(habit_checkins.completed_at,excluded.completed_at) ELSE NULL END,updated_at=excluded.updated_at,record_version=habit_checkins.record_version+1`, habitID, date, value, boolInt(completed), note, func() any {
		if completed {
			return now
		}
		return nil
	}(), now)
	if err != nil {
		return HabitCheckinMutationResult{}, err
	}
	checkin, err := readHabitCheckin(tx, habitID, date)
	if err != nil {
		return HabitCheckinMutationResult{}, err
	}
	entityID := habitID + ":" + date
	if err = enqueueGenericSync(tx, "habit_checkin", entityID, "upsert", checkin, checkin.SyncRevision, checkin.RecordVersion); err != nil {
		return HabitCheckinMutationResult{}, err
	}
	event, err := insertEvent(tx, commandID, "habit_checkin", entityID, "updated", []string{"value", "completed", "note", "completedAt"}, now)
	if err != nil {
		return HabitCheckinMutationResult{}, err
	}
	result := HabitCheckinMutationResult{Checkin: checkin, Event: event}
	encoded, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), now); err != nil {
		return HabitCheckinMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return HabitCheckinMutationResult{}, err
	}
	return result, nil
}

func (repository *Repository) habitCommand(commandID string, action func(*sql.Tx) (HabitMutationResult, error)) (HabitMutationResult, error) {
	tx, err := repository.db.BeginTx(context.Background(), nil)
	if err != nil {
		return HabitMutationResult{}, err
	}
	defer tx.Rollback()
	var stored string
	err = tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&stored)
	if err == nil {
		var result HabitMutationResult
		if json.Unmarshal([]byte(stored), &result) != nil {
			return HabitMutationResult{}, ErrConflict
		}
		return result, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return HabitMutationResult{}, err
	}
	result, err := action(tx)
	if err != nil {
		return HabitMutationResult{}, err
	}
	encoded, _ := json.Marshal(result)
	if _, err = tx.Exec(`INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)`, commandID, string(encoded), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return HabitMutationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return HabitMutationResult{}, err
	}
	return result, nil
}

func storedHabitCheckinResult(tx *sql.Tx, commandID string) (HabitCheckinMutationResult, bool, error) {
	var raw string
	err := tx.QueryRow(`SELECT response_json FROM kernel_commands WHERE command_id=?`, commandID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return HabitCheckinMutationResult{}, false, nil
	}
	if err != nil {
		return HabitCheckinMutationResult{}, false, err
	}
	var result HabitCheckinMutationResult
	if json.Unmarshal([]byte(raw), &result) != nil {
		return result, false, ErrConflict
	}
	return result, true, nil
}
func normalizeHabitInput(input HabitInput) (HabitInput, error) {
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" || len(input.Title) > 100 || !validHabitDate(input.StartDate) {
		return input, ErrInvalidTaskCard
	}
	if input.Kind != "boolean" && input.Kind != "count" && input.Kind != "duration" {
		input.Kind = "boolean"
	}
	if input.Kind == "boolean" {
		input.TargetValue = 1
	}
	if input.TargetValue < 1 || math.IsNaN(input.TargetValue) || math.IsInf(input.TargetValue, 0) {
		return input, ErrInvalidTaskCard
	}
	input.Unit = strings.TrimSpace(input.Unit)
	if input.Kind == "count" {
		input.Unit = "次"
	} else if input.Kind == "boolean" {
		input.Unit = ""
	} else if input.Unit == "" || len([]rune(input.Unit)) > 20 {
		return input, ErrInvalidTaskCard
	}
	if !regexp.MustCompile(`^#[0-9a-fA-F]{6}$`).MatchString(input.Color) {
		input.Color = "#4f9688"
	}
	seen := map[int]bool{}
	days := []int{}
	for _, day := range input.Weekdays {
		if day < 0 || day > 6 {
			return input, ErrInvalidTaskCard
		}
		if !seen[day] {
			seen[day] = true
			days = append(days, day)
		}
	}
	sort.Ints(days)
	input.Weekdays = days
	seenMonthDays := map[int]bool{}
	monthDays := []int{}
	for _, day := range input.MonthDays {
		if day < 1 || day > 31 {
			return input, ErrInvalidTaskCard
		}
		if !seenMonthDays[day] {
			seenMonthDays[day] = true
			monthDays = append(monthDays, day)
		}
	}
	sort.Ints(monthDays)
	input.MonthDays = monthDays
	if (len(input.Weekdays) > 0) == (len(input.MonthDays) > 0) {
		return input, ErrInvalidTaskCard
	}
	if input.EndDate != nil && (!validHabitDate(*input.EndDate) || *input.EndDate < input.StartDate) {
		return input, ErrInvalidTaskCard
	}
	if input.ProjectID != nil && *input.ProjectID == "" {
		input.ProjectID = nil
	}
	return input, nil
}
func validHabitDate(value string) bool {
	if !habitDatePattern.MatchString(value) {
		return false
	}
	parsed, err := time.Parse("2006-01-02", value)
	return err == nil && parsed.Format("2006-01-02") == value
}
func habitScheduled(h Habit, date string) bool {
	if date < h.StartDate || h.EndDate != nil && date > *h.EndDate {
		return false
	}
	parsed, _ := time.Parse("2006-01-02", date)
	if len(h.MonthDays) > 0 {
		for _, day := range h.MonthDays {
			if day == parsed.Day() {
				return true
			}
		}
		return false
	}
	for _, day := range h.Weekdays {
		if day == int(parsed.Weekday()) {
			return true
		}
	}
	return false
}
func habitStatisticsStart(end, statisticsRange string) string {
	if statisticsRange == "all" {
		return "0001-01-01"
	}
	value, _ := time.Parse("2006-01-02", end)
	days := map[string]int{"7d": 6, "30d": 29, "90d": 89, "1y": 364}[statisticsRange]
	return value.AddDate(0, 0, -days).Format("2006-01-02")
}

func habitStats(h Habit, completed map[string]bool, values map[string]float64, today, statisticsRange, statisticsEnd string) HabitWithStats {
	result := HabitWithStats{Habit: h}
	cursor, _ := time.Parse("2006-01-02", today)
	first := true
	for i := 0; i < 3660; i++ {
		key := cursor.Format("2006-01-02")
		if habitScheduled(h, key) {
			if completed[key] {
				result.CurrentStreak++
			} else if !(first && key == today) {
				break
			}
			first = false
		}
		cursor = cursor.AddDate(0, 0, -1)
	}
	start, _ := time.Parse("2006-01-02", h.StartDate)
	end, _ := time.Parse("2006-01-02", today)
	var running int64
	for cursor, i := start, 0; !cursor.After(end) && i < 36600; cursor, i = cursor.AddDate(0, 0, 1), i+1 {
		key := cursor.Format("2006-01-02")
		if !habitScheduled(h, key) {
			continue
		}
		if completed[key] {
			running++
			if running > result.LongestStreak {
				result.LongestStreak = running
			}
		} else {
			running = 0
		}
	}
	planned, done := 0, 0
	todayTime, _ := time.Parse("2006-01-02", today)
	for i := 0; i < 30; i++ {
		key := todayTime.AddDate(0, 0, -i).Format("2006-01-02")
		if habitScheduled(h, key) {
			planned++
			if completed[key] {
				done++
			}
		}
	}
	if planned > 0 {
		result.CompletionRate30 = float64(done) / float64(planned)
	}
	effectiveEnd := statisticsEnd
	if h.EndDate != nil && *h.EndDate < effectiveEnd {
		effectiveEnd = *h.EndDate
	}
	effectiveStart := habitStatisticsStart(effectiveEnd, statisticsRange)
	if effectiveStart < h.StartDate {
		effectiveStart = h.StartDate
	}
	startRange, _ := time.Parse("2006-01-02", effectiveStart)
	endRange, _ := time.Parse("2006-01-02", effectiveEnd)
	for cursor, i := startRange, 0; !cursor.After(endRange) && i < 36600; cursor, i = cursor.AddDate(0, 0, 1), i+1 {
		key := cursor.Format("2006-01-02")
		if !habitScheduled(h, key) {
			continue
		}
		result.StatisticsPlannedDays++
		if completed[key] {
			result.StatisticsCompletedDays++
		}
		if values[key] > 0 {
			result.StatisticsTotalValue += values[key]
		}
	}
	if result.StatisticsPlannedDays > 0 {
		result.StatisticsCompletionRate = float64(result.StatisticsCompletedDays) / float64(result.StatisticsPlannedDays)
		result.StatisticsAverageValue = result.StatisticsTotalValue / float64(result.StatisticsPlannedDays)
	}
	return result
}
func habitSyncPayload(h Habit) map[string]any {
	return map[string]any{"title": h.Title, "kind": h.Kind, "targetValue": h.TargetValue, "unit": h.Unit, "color": h.Color, "weekdays": h.Weekdays, "monthDays": h.MonthDays, "startDate": h.StartDate, "endDate": h.EndDate, "projectId": h.ProjectID, "archivedAt": h.ArchivedAt, "deletedAt": h.DeletedAt, "createdAt": h.CreatedAt, "updatedAt": h.UpdatedAt}
}

func scanHabit(row rowScanner) (Habit, error) {
	var h Habit
	var weekdays string
	var monthDays string
	var end, project, archived, deleted sql.NullString
	err := row.Scan(&h.ID, &h.Title, &h.Kind, &h.TargetValue, &h.Unit, &h.Color, &weekdays, &monthDays, &h.StartDate, &end, &project, &archived, &deleted, &h.CreatedAt, &h.UpdatedAt, &h.RecordVersion, &h.SyncRevision)
	h.EndDate = nullableString(end)
	h.ProjectID = nullableString(project)
	h.ArchivedAt = nullableString(archived)
	h.DeletedAt = nullableString(deleted)
	if json.Unmarshal([]byte(weekdays), &h.Weekdays) != nil {
		h.Weekdays = []int{0, 1, 2, 3, 4, 5, 6}
	}
	if json.Unmarshal([]byte(monthDays), &h.MonthDays) != nil {
		h.MonthDays = []int{}
	}
	return h, err
}
func readHabit(query interface{ QueryRow(string, ...any) *sql.Row }, id string) (Habit, error) {
	return scanHabit(query.QueryRow(`SELECT id,title,kind,target_value,unit,color,weekdays_json,month_days_json,start_date,end_date,project_id,archived_at,deleted_at,created_at,updated_at,record_version,sync_revision FROM habits WHERE id=?`, id))
}
func scanHabitCheckin(row rowScanner) (HabitCheckin, error) {
	var c HabitCheckin
	var completed int64
	var completedAt sql.NullString
	err := row.Scan(&c.HabitID, &c.Date, &c.Value, &completed, &c.Note, &completedAt, &c.UpdatedAt, &c.RecordVersion, &c.SyncRevision)
	c.Completed = completed != 0
	c.CompletedAt = nullableString(completedAt)
	return c, err
}
func readHabitCheckin(query interface{ QueryRow(string, ...any) *sql.Row }, habitID, date string) (HabitCheckin, error) {
	return scanHabitCheckin(query.QueryRow(`SELECT habit_id,date,value,completed,note,completed_at,updated_at,record_version,sync_revision FROM habit_checkins WHERE habit_id=? AND date=?`, habitID, date))
}
