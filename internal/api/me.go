package api

// Who is asking.
//
// Packrat does not log anyone in. It runs behind the Burrow portal, which
// authenticates each request (a logged-in browser's session) and passes on
// whom it is from; Server.guard, through Burrow's app.Guard, refuses a
// request without that. In development and the tests there is no portal,
// and every request is the dev user's (Server.DevUser).
//
//	GET   /api/me         {"user": {"id", "name", "color", "is_admin"}, "prefs": {"sticky_headings"}}: the logged-in user and their preferences
//	PATCH /api/me/prefs   {"sticky_headings"}: change them; returns {"prefs": {...}}
//
// Everyone who can log in can do everything: there are no permissions here.
// What is one user's own is their preferences and the lists they have pinned
// (lists.go); an item's owner is only said, and keeps nobody from changing
// it. The users themselves are the portal's (its Core schema): Packrat reads
// them, and changes none.
//
// Packrat has no API for other programs, so an API token (which stands for a
// program, not a person) is good for nothing here but the version. The
// portal does not pass tokens on to Packrat either (its registry entry has
// no TOKEN_PATHS); the check here does not depend on that.
//
// Cross-site requests are the portal's to refuse, and it does, for every
// app behind it.

import (
	"errors"
	"net/http"

	"github.com/lopezec007/burrow/app"
	"github.com/lopezec007/burrow/core"
)

func init() {
	register(func(s *Server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/me", s.getMe)
		mux.HandleFunc("PATCH /api/me/prefs", s.updatePrefs)
	})
}

// personOnly lets everything through but a request made with an API token,
// which it answers (403). The version is anyone's to read, and /api/me says
// for itself that a token is no one (401, as every app behind the portal
// answers it).
func personOnly(w http.ResponseWriter, r *http.Request) bool {
	id, ok := app.From(r.Context())
	if !ok || id.Auth != app.AuthToken || r.URL.Path == "/api/version" || r.URL.Path == "/api/me" {
		return true
	}
	writeJSON(w, http.StatusForbidden, map[string]string{"error": "Packrat has no API for API tokens"})
	return false
}

// me is the logged-in user as the title bar needs them.
type me struct {
	ID      int64   `json:"id"`
	Name    string  `json:"name"`
	Color   *string `json:"color"`
	IsAdmin bool    `json:"is_admin"`
}

// person is the user who is asking. When there is none it answers the request
// (401) and says false.
func (s *Server) person(w http.ResponseWriter, r *http.Request) (core.User, bool) {
	id, _ := app.From(r.Context())
	if id.UserID == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not logged in"})
		return core.User{}, false
	}
	u, err := core.UserByID(r.Context(), s.St.Pool, id.UserID)
	if errors.Is(err, core.ErrNoUser) {
		// Deleted in the portal since the request was let in.
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not logged in"})
		return core.User{}, false
	}
	if err != nil {
		writeErr(w, err)
		return core.User{}, false
	}
	return u, true
}

func (s *Server) getMe(w http.ResponseWriter, r *http.Request) {
	u, ok := s.person(w, r)
	if !ok {
		return
	}
	prefs, err := s.St.UserPrefs(r.Context(), u.ID)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":  me{ID: u.ID, Name: u.Name, Color: u.Color, IsAdmin: u.IsAdmin},
		"prefs": prefs,
	})
}

func (s *Server) updatePrefs(w http.ResponseWriter, r *http.Request) {
	u, ok := s.person(w, r)
	if !ok {
		return
	}
	f, err := decodeFields(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	prefs, err := s.St.UpdatePrefs(r.Context(), u.ID, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"prefs": prefs})
}
