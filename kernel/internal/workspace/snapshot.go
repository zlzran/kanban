package workspace

import (
	"context"
	"database/sql"
)

type database interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
	Exec(string, ...any) (sql.Result, error)
	Begin() (*sql.Tx, error)
	BeginTx(context.Context, *sql.TxOptions) (*sql.Tx, error)
	Close() error
}

// A page may issue several SQL statements. Bind them to one read transaction
// so the cursor, counts and card contents share the same committed revision.
type snapshot struct {
	tx  *sql.Tx
	ctx context.Context
}

func (s snapshot) Exec(string, ...any) (sql.Result, error)                  { return nil, ErrReadOnly }
func (s snapshot) Begin() (*sql.Tx, error)                                  { return nil, ErrReadOnly }
func (s snapshot) BeginTx(context.Context, *sql.TxOptions) (*sql.Tx, error) { return nil, ErrReadOnly }
func (s snapshot) Close() error                                             { return s.tx.Rollback() }

func (s snapshot) Query(q string, args ...any) (*sql.Rows, error) {
	return s.tx.QueryContext(s.ctx, q, args...)
}
func (s snapshot) QueryRow(q string, args ...any) *sql.Row {
	return s.tx.QueryRowContext(s.ctx, q, args...)
}
func (r *Repository) ReadSnapshot(ctx context.Context) (*Repository, func(), error) {
	if r.readers == nil {
		return r, func() {}, nil
	}
	return r.readSnapshotFrom(ctx, r.readers)
}

func (r *Repository) readSnapshotFrom(ctx context.Context, readers *sql.DB) (*Repository, func(), error) {
	conn, err := readers.Conn(ctx)
	if err != nil {
		return nil, nil, err
	}
	tx, err := conn.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		conn.Close()
		return nil, nil, err
	}
	if err = r.scopeSnapshot(tx); err != nil {
		tx.Rollback()
		conn.Close()
		return nil, nil, err
	}
	return &Repository{snapshotOwner: r, readConn: conn, searchCache: r.searchCache, search: r.search, stats: r.stats, db: snapshot{tx, ctx}, v2Generation: r.v2Generation, v2Workspace: r.v2Workspace}, func() { _ = tx.Rollback(); conn.Close() }, nil
}
