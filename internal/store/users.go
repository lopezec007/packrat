package store

// What is one user's own: the lists they have pinned (List_Pins) and their
// preferences (User_Prefs). Everything else in Packrat is everyone's.
//
// The users themselves are the portal's (Users, in its Core schema): they
// are named here by ID, and when the portal deletes one their rows go too.

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
)

// PinnedLists is the lists a user has pinned, by ID.
func (s *Store) PinnedLists(ctx context.Context, userID int64) (map[int64]bool, error) {
	out := map[int64]bool{}
	if !fitsSmallint(userID) {
		return out, nil
	}
	rows, err := s.Pool.Query(ctx, `SELECT List_ID FROM List_Pins WHERE User_ID = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// PinList pins a list for a user, or unpins it. Doing either twice is the
// same as doing it once.
func (s *Store) PinList(ctx context.Context, userID, listID int64, pinned bool) error {
	if !fitsSmallint(listID) {
		return ErrNotFound
	}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		// FOR SHARE: the list cannot be deleted before the pin is written.
		var one int
		err := tx.QueryRow(ctx, `SELECT 1 FROM Lists WHERE ID = $1 FOR SHARE`, listID).Scan(&one)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if pinned {
			_, err = tx.Exec(ctx, `INSERT INTO List_Pins (User_ID, List_ID) VALUES ($1, $2) ON CONFLICT DO NOTHING`, userID, listID)
		} else {
			_, err = tx.Exec(ctx, `DELETE FROM List_Pins WHERE User_ID = $1 AND List_ID = $2`, userID, listID)
		}
		return err
	})
	return TranslateErr(err, "pin")
}

// Prefs is a user's preferences.
type Prefs struct {
	// StickyHeadings keeps the headings of the container and compartment
	// being read at the top of the page while a list is scrolled.
	StickyHeadings bool `json:"sticky_headings"`
}

// defaultPrefs is what a user who has changed nothing has (they have no row
// in User_Prefs); the column's default is the same.
var defaultPrefs = Prefs{StickyHeadings: true}

// UserPrefs returns a user's preferences.
func (s *Store) UserPrefs(ctx context.Context, userID int64) (Prefs, error) {
	p := defaultPrefs
	err := s.Pool.QueryRow(ctx, `SELECT Sticky_Headings FROM User_Prefs WHERE User_ID = $1`, userID).Scan(&p.StickyHeadings)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return Prefs{}, err
	}
	return p, nil
}

// UpdatePrefs changes the preferences the caller sent (fields:
// sticky_headings) and returns them all as they now are.
func (s *Store) UpdatePrefs(ctx context.Context, userID int64, f Fields) (Prefs, error) {
	if err := f.only("the preferences", "sticky_headings"); err != nil {
		return Prefs{}, err
	}
	if raw, ok := f["sticky_headings"]; ok {
		var v bool
		if IsNull(raw) || json.Unmarshal(raw, &v) != nil {
			return Prefs{}, Invalid("sticky_headings must be true or false")
		}
		if _, err := s.Pool.Exec(ctx, `
			INSERT INTO User_Prefs (User_ID, Sticky_Headings) VALUES ($1, $2)
			ON CONFLICT (User_ID) DO UPDATE SET Sticky_Headings = EXCLUDED.Sticky_Headings`, userID, v); err != nil {
			return Prefs{}, TranslateErr(err, "preference")
		}
	}
	return s.UserPrefs(ctx, userID)
}
