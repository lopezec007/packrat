package api

// The library and settings tables (item categories, storage locations,
// statuses, items, compartments): one generic set of routes over
// store.RefTables.
//
//	GET    /api/ref                 every table: {"item_categories": [...], ..., "items": [...], "compartments": [...]},
//	                                and "users": [{id, name, color}], who an item can belong to
//	GET    /api/ref/{table}         one table's rows
//	POST   /api/ref/{table}         create; body = the columns; returns the row (201)
//	PATCH  /api/ref/{table}/{id}    partial update; returns the row
//	DELETE /api/ref/{table}/{id}    delete (409 while the row is in use)
//	POST   /api/statuses/order      {ids: [every status id, from the worst to the best]}: rank the statuses; returns them
//
// The users are the portal's, not a table of Packrat's: they are in the
// first of these to be read, and /api/ref/users is no route.

import (
	"net/http"

	"github.com/lopezec007/burrow/core"

	"packrat/internal/store"
)

func init() {
	register(func(s *Server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/ref", s.listAllRef)
		mux.HandleFunc("GET /api/ref/{table}", s.listRef)
		mux.HandleFunc("POST /api/ref/{table}", s.createRef)
		mux.HandleFunc("PATCH /api/ref/{table}/{id}", s.updateRef)
		mux.HandleFunc("DELETE /api/ref/{table}/{id}", s.deleteRef)
		mux.HandleFunc("POST /api/statuses/order", s.orderStatuses)
	})
}

func (s *Server) orderStatuses(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []int64 `json:"ids"`
	}
	if err := decode(w, r, &body); err != nil {
		writeErr(w, err)
		return
	}
	rows, err := s.St.OrderStatuses(r.Context(), body.IDs)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

func refTable(r *http.Request) (*store.RefTable, error) {
	t := store.RefTableByKey(r.PathValue("table"))
	if t == nil {
		return nil, store.ErrNotFound
	}
	return t, nil
}

// owner is a user as an item's owner is shown.
type owner struct {
	ID    int64   `json:"id"`
	Name  string  `json:"name"`
	Color *string `json:"color"`
}

func (s *Server) listAllRef(w http.ResponseWriter, r *http.Request) {
	all, err := s.St.ListAllRef(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	// Every user, by name, the virtual ones too: an owner need not be a
	// person who logs in.
	users, err := core.Users(r.Context(), s.St.Pool)
	if err != nil {
		writeErr(w, err)
		return
	}
	owners := make([]owner, len(users))
	for i, u := range users {
		owners[i] = owner{ID: u.ID, Name: u.Name, Color: u.Color}
	}
	out := make(map[string]any, len(all)+1)
	for key, rows := range all {
		out[key] = rows
	}
	out["users"] = owners
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) listRef(w http.ResponseWriter, r *http.Request) {
	t, err := refTable(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	rows, err := s.St.ListRef(r.Context(), t)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

func (s *Server) createRef(w http.ResponseWriter, r *http.Request) {
	t, err := refTable(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	f, err := decodeFields(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	row, err := s.St.CreateRef(r.Context(), t, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, row)
}

func (s *Server) updateRef(w http.ResponseWriter, r *http.Request) {
	t, err := refTable(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	f, err := decodeFields(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	row, err := s.St.UpdateRef(r.Context(), t, id, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, row)
}

func (s *Server) deleteRef(w http.ResponseWriter, r *http.Request) {
	t, err := refTable(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := s.St.DeleteRef(r.Context(), t, id); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
