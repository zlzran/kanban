package workspace

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"slices"
	"strings"
	"unicode/utf16"

	"golang.org/x/crypto/scrypt"
)

// SecurityAnswer exists only during the request. Never include it in a policy,
// public response, outbox, diagnostic or undo entry.
type SecurityAnswer struct {
	ID     string `json:"questionId"`
	Answer string `json:"answer"`
}
type securityQuestion struct {
	ID   string `json:"questionId"`
	Salt string `json:"answerSalt"`
	Hash string `json:"answerHash"`
}

func knownQuestion(id string) bool {
	switch id {
	case "first_school", "childhood_nickname", "first_pet", "favorite_teacher", "childhood_street", "memorable_city":
		return true
	}
	return false
}
func validQuestions(q []securityQuestion) bool {
	if len(q) != 2 || q[0].ID == q[1].ID {
		return false
	}
	for _, question := range q {
		salt, e := base64.StdEncoding.DecodeString(question.Salt)
		hash, h := base64.StdEncoding.DecodeString(question.Hash)
		if !knownQuestion(question.ID) || e != nil || h != nil || len(salt) != 16 || len(hash) != 32 {
			return false
		}
	}
	return true
}

func localQuestions(db privacyReader, p privacyPolicy) []securityQuestion {
	var raw []byte
	if db.QueryRow("SELECT value_json FROM app_state WHERE key='project_privacy'").Scan(&raw) != nil {
		return nil
	}
	legacy, err := decodePolicy(raw)
	if err != nil || legacy.Version != 2 || legacy.Salt != p.Salt || legacy.Hash != p.Hash {
		return nil
	}
	return legacy.Questions
}

func normalizeAnswer(value string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.ReplaceAll(value, "\uFEFF", " ")), " "))
}
func newVerifier(value string) (string, string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", "", err
	}
	key, err := scrypt.Key([]byte(value), salt, 16384, 8, 1, 32)
	return base64.StdEncoding.EncodeToString(salt), base64.StdEncoding.EncodeToString(key), err
}
func verifySecret(value, salt, hash string) bool {
	s, e := base64.StdEncoding.DecodeString(salt)
	h, f := base64.StdEncoding.DecodeString(hash)
	if e != nil || f != nil || len(s) != 16 || len(h) != 32 {
		return false
	}
	k, err := scrypt.Key([]byte(value), s, 16384, 8, 1, 32)
	return err == nil && subtle.ConstantTimeCompare(k, h) == 1
}
func makeQuestions(answers []SecurityAnswer) ([]securityQuestion, error) {
	if len(answers) != 2 || answers[0].ID == answers[1].ID {
		return nil, ErrInvalidAppState
	}
	questions := make([]securityQuestion, 2)
	for i, a := range answers {
		value := normalizeAnswer(a.Answer)
		if !knownQuestion(a.ID) || len(utf16.Encode([]rune(value))) < 2 {
			return nil, ErrInvalidAppState
		}
		salt, hash, err := newVerifier(value)
		if err != nil {
			return nil, err
		}
		questions[i] = securityQuestion{a.ID, salt, hash}
	}
	return questions, nil
}
func correctAnswers(q []securityQuestion, answers []SecurityAnswer) bool {
	if !validQuestions(q) || len(answers) != 2 || answers[0].ID == answers[1].ID {
		return false
	}
	submitted := map[string]string{}
	for _, a := range answers {
		submitted[a.ID] = normalizeAnswer(a.Answer)
	}
	ok := true
	for _, question := range q {
		if !verifySecret(submitted[question.ID], question.Salt, question.Hash) {
			ok = false
		}
	}
	return ok
}

func (r *Repository) updateCredentials(p privacyPolicy, q PrivacyRequest) (privacyPolicy, error) {
	if p.Version == 0 {
		return p, ErrInvalidAppState
	}
	next := p
	if q.Action == "recover" {
		if !correctAnswers(p.Questions, q.Answers) {
			return p, ErrInvalidAppState
		}
	} else if !r.allows(p) || !verifySecret(q.Password, p.Salt, p.Hash) {
		return p, ErrInvalidAppState
	}
	var err error
	if q.Action == "questions" {
		next.Version = 2
		next.Questions, err = makeQuestions(q.Answers)
	} else {
		if len(utf16.Encode([]rune(q.NewPassword))) < 8 {
			return p, ErrInvalidAppState
		}
		next.Salt, next.Hash, err = newVerifier(q.NewPassword)
	}
	if err != nil {
		return p, err
	}
	tx, err := r.db.Begin()
	if err != nil {
		return p, err
	}
	defer tx.Rollback()
	current, err := readPolicy(tx)
	if err != nil || current.Hash != p.Hash || current.Salt != p.Salt || !slices.Equal(current.Questions, p.Questions) || !slices.Equal(current.IDs, p.IDs) {
		return p, ErrConflict
	}
	if r.v2 != nil {
		var pending bool
		if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_inbox WHERE reason='privacy' AND due<0)").Scan(&pending); err != nil || pending {
			return p, ErrConflict
		}
	}
	if err = writePolicy(tx, next); err != nil {
		return p, err
	}
	return next, tx.Commit()
}
