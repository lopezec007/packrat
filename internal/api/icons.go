package api

// The icons a category can carry (package icons: Material Design Icons,
// built into the binary), for the picker that chooses one.
//
//	GET /api/icons?q=bag&limit=120   {"icons": [{"name", "path"}, ...], "total": n, "version": "7.4.47"}
//
// Every word of q must be found in an icon's name, aliases or tags; the best
// matches come first. Without q, a few suggestions. limit: 1 to 500 (120).

import (
	"net/http"
	"strconv"

	"packrat/internal/icons"
	"packrat/internal/store"
)

func init() {
	register(func(s *Server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/icons", s.searchIcons)
	})
}

func (s *Server) searchIcons(w http.ResponseWriter, r *http.Request) {
	limit := 120
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 500 {
			writeErr(w, store.Invalid("limit must be a whole number from 1 to 500"))
			return
		}
		limit = n
	}
	q := r.URL.Query().Get("q")
	if len(q) > 200 {
		writeErr(w, store.Invalid("q is too long"))
		return
	}
	found := icons.Search(q, limit)
	writeJSON(w, http.StatusOK, map[string]any{"icons": found, "total": len(found), "version": icons.Version})
}
