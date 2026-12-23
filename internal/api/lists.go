package api

// Lists and what is on them.
//
//	GET    /api/lists                    every list with its row and status counts, the lists it links, how many link it, and whether the user asking has pinned it
//	POST   /api/lists                    create: {name, list_category_id, list_status_id, comments, sources: [list ids to combine]}; returns the list with its contents (201)
//	POST   /api/lists/preview            {sources: [list ids]} -> {rows: n, linked: n}: how many entries a list made from them would have, and how many lists it would link
//	GET    /api/lists/{id}               one list with its contents, and those of the lists it links (linked)
//	PATCH  /api/lists/{id}               {name, list_category_id, list_status_id, comments, root_id}; returns the list with its contents
//	DELETE /api/lists/{id}               delete the list and everything on it
//	PUT    /api/lists/{id}/pin           pin the list for the user asking; returns {pinned: true}
//	DELETE /api/lists/{id}/pin           unpin it; returns {pinned: false}
//	POST   /api/lists/{id}/statuses      {status_id}: give every row, and every linked entry, that status; returns the list with its contents
//	POST   /api/lists/{id}/import        {sources: [list ids]}: add what those lists have and this one does not, and link what they link; returns {added, raised, linked, list}
//	POST   /api/lists/{id}/import/preview  the same, without doing it: {added, raised, linked}
//	POST   /api/lists/{id}/links         {sources: [list ids], parent_id, compartment_id}: link those lists, there; returns the list with its contents
//	PATCH  /api/lists/{id}/links/{source}  {parent_id, compartment_id}: move a link; returns the list with its contents
//	DELETE /api/lists/{id}/links/{source}  stop linking that list; returns the list with its contents
//	POST   /api/lists/{id}/links/{source}/copy  turn the link into a copy of the list's entries; returns {added, raised, linked, list}
//	PATCH  /api/lists/{id}/linked/{content}  {status_id, notes}: a linked entry's status and notes on this list; returns the entry as the list shows it
//	GET    /api/items/{id}/lists         the lists an item is on: [{id, name, list_category_id, entries}], by name
//	POST   /api/lists/{id}/contents      add an item: {item_id, parent_id (or container_id), compartment_id, quantity, unit, status_id, notes}; returns the row (201)
//	PATCH  /api/contents/{id}            {parent_id (or container_id), compartment_id, quantity, unit, status_id, notes}; returns the row
//	DELETE /api/contents/{id}            remove a row; ?contents=keep moves what is inside it up instead of removing it too

import (
	"context"
	"net/http"

	"github.com/lopezec007/burrow/app"

	"packrat/internal/store"
)

func init() {
	register(func(s *Server, mux *http.ServeMux) {
		mux.HandleFunc("GET /api/lists", s.listLists)
		mux.HandleFunc("POST /api/lists", s.createList)
		mux.HandleFunc("POST /api/lists/preview", s.previewList)
		mux.HandleFunc("GET /api/lists/{id}", s.getList)
		mux.HandleFunc("PATCH /api/lists/{id}", s.updateList)
		mux.HandleFunc("DELETE /api/lists/{id}", s.deleteList)
		mux.HandleFunc("PUT /api/lists/{id}/pin", s.pinList)
		mux.HandleFunc("DELETE /api/lists/{id}/pin", s.unpinList)
		mux.HandleFunc("POST /api/lists/{id}/statuses", s.setAllStatuses)
		mux.HandleFunc("POST /api/lists/{id}/import", s.importLists)
		mux.HandleFunc("POST /api/lists/{id}/import/preview", s.previewImport)
		mux.HandleFunc("POST /api/lists/{id}/links", s.linkLists)
		mux.HandleFunc("PATCH /api/lists/{id}/links/{source}", s.moveLink)
		mux.HandleFunc("DELETE /api/lists/{id}/links/{source}", s.unlinkList)
		mux.HandleFunc("POST /api/lists/{id}/links/{source}/copy", s.convertLink)
		mux.HandleFunc("PATCH /api/lists/{id}/linked/{content}", s.updateLinked)
		mux.HandleFunc("GET /api/items/{id}/lists", s.listsOfItem)
		mux.HandleFunc("POST /api/lists/{id}/contents", s.addContent)
		mux.HandleFunc("PATCH /api/contents/{id}", s.updateContent)
		mux.HandleFunc("DELETE /api/contents/{id}", s.deleteContent)
	})
}

// listedList is a list as the Lists page gets it: Pinned is the asking
// user's own, and so no part of the list itself.
type listedList struct {
	store.List
	Pinned bool `json:"pinned"`
}

func (s *Server) listLists(w http.ResponseWriter, r *http.Request) {
	lists, err := s.St.ListLists(r.Context())
	if err != nil {
		writeErr(w, err)
		return
	}
	id, _ := app.From(r.Context())
	pinned, err := s.St.PinnedLists(r.Context(), id.UserID)
	if err != nil {
		writeErr(w, err)
		return
	}
	out := make([]listedList, len(lists))
	for i, l := range lists {
		out[i] = listedList{List: l, Pinned: pinned[l.ID]}
	}
	writeJSON(w, http.StatusOK, out)
}

// pinList and unpinList take no body (any that is sent is not read).
func (s *Server) pinList(w http.ResponseWriter, r *http.Request) { s.setPinned(w, r, true) }

func (s *Server) unpinList(w http.ResponseWriter, r *http.Request) { s.setPinned(w, r, false) }

func (s *Server) setPinned(w http.ResponseWriter, r *http.Request, pinned bool) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	u, ok := s.person(w, r)
	if !ok {
		return
	}
	if err := s.St.PinList(r.Context(), u.ID, id, pinned); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"pinned": pinned})
}

func (s *Server) createList(w http.ResponseWriter, r *http.Request) {
	var n store.NewList
	if err := decode(w, r, &n); err != nil {
		writeErr(w, err)
		return
	}
	list, err := s.St.CreateList(r.Context(), n)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, list)
}

func (s *Server) previewList(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Sources []int64 `json:"sources"`
	}
	if err := decode(w, r, &body); err != nil {
		writeErr(w, err)
		return
	}
	p, err := s.St.PreviewMerge(r.Context(), body.Sources)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) getList(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	list, err := s.St.GetList(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) updateList(w http.ResponseWriter, r *http.Request) {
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
	list, err := s.St.UpdateList(r.Context(), id, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) deleteList(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := s.St.DeleteList(r.Context(), id); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) setAllStatuses(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	var body struct {
		StatusID *int64 `json:"status_id"`
	}
	if err := decode(w, r, &body); err != nil {
		writeErr(w, err)
		return
	}
	if body.StatusID == nil {
		writeErr(w, store.Invalid("status_id is required"))
		return
	}
	list, err := s.St.SetAllStatuses(r.Context(), id, *body.StatusID)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) importLists(w http.ResponseWriter, r *http.Request) {
	s.importInto(w, r, s.St.ImportLists)
}

func (s *Server) previewImport(w http.ResponseWriter, r *http.Request) {
	s.importInto(w, r, s.St.PreviewImport)
}

func (s *Server) importInto(w http.ResponseWriter, r *http.Request, do func(context.Context, int64, []int64) (*store.Imported, error)) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	var body struct {
		Sources []int64 `json:"sources"`
	}
	if err := decode(w, r, &body); err != nil {
		writeErr(w, err)
		return
	}
	res, err := do(r.Context(), id, body.Sources)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) linkLists(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	var body struct {
		Sources []int64 `json:"sources"`
		store.LinkPlace
	}
	if err := decode(w, r, &body); err != nil {
		writeErr(w, err)
		return
	}
	list, err := s.St.LinkLists(r.Context(), id, body.Sources, body.LinkPlace)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) unlinkList(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	source, err := pathValueID(r, "source")
	if err != nil {
		writeErr(w, err)
		return
	}
	list, err := s.St.UnlinkList(r.Context(), id, source)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) moveLink(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	source, err := pathValueID(r, "source")
	if err != nil {
		writeErr(w, err)
		return
	}
	f, err := decodeFields(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	list, err := s.St.MoveLink(r.Context(), id, source, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// convertLink takes no body (any that is sent is not read).
func (s *Server) convertLink(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	source, err := pathValueID(r, "source")
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := s.St.ConvertLink(r.Context(), id, source)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) updateLinked(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	content, err := pathValueID(r, "content")
	if err != nil {
		writeErr(w, err)
		return
	}
	f, err := decodeFields(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	entry, err := s.St.UpdateLinked(r.Context(), id, content, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (s *Server) listsOfItem(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	lists, err := s.St.ListsOfItem(r.Context(), id)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lists)
}

func (s *Server) addContent(w http.ResponseWriter, r *http.Request) {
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
	row, err := s.St.AddContent(r.Context(), id, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, row)
}

func (s *Server) updateContent(w http.ResponseWriter, r *http.Request) {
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
	row, err := s.St.UpdateContent(r.Context(), id, f)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, row)
}

func (s *Server) deleteContent(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	keep := false
	switch r.URL.Query().Get("contents") {
	case "", "remove":
	case "keep":
		keep = true
	default:
		writeErr(w, store.Invalid(`contents must be "remove" or "keep"`))
		return
	}
	if err := s.St.DeleteContent(r.Context(), id, keep); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
