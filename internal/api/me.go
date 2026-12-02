package api

// Who is asking.
//
// Packrat does not log anyone in. It runs behind the Burrow portal, which
// authenticates each request (a logged-in browser's session) and passes on
// whom it is from; Server.guard, through Burrow's app.Guard, refuses a
// request without that. In development and the tests there is no portal,
// and every request is the dev user's (Server.DevUser).
//
//	GET /api/me   {"user": {"id", "name", "color", "is_admin"}}: the logged-in user
//
// Everyone who can log in can do everything: there are no permissions here,
// and nothing in Packrat belongs to one user rather than another. The users
// themselves are the portal's (its Core schema); Packrat only reads the one
// who is asking, for the title bar.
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

func (s *Server) getMe(w http.ResponseWriter, r *http.Request) {
	id, _ := app.From(r.Context())
	if id.UserID == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not logged in"})
		return
	}
	u, err := core.UserByID(r.Context(), s.St.Pool, id.UserID)
	if errors.Is(err, core.ErrNoUser) {
		// Deleted in the portal since the request was let in.
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not logged in"})
		return
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": me{ID: u.ID, Name: u.Name, Color: u.Color, IsAdmin: u.IsAdmin}})
}
