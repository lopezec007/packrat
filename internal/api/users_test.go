package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"packrat/internal/testdb"
)

// What is one user's own over HTTP: the lists they have pinned and their
// preferences; and the users an item can belong to.

// pinned lists the names of the lists GET /api/lists says are pinned, to
// whoever the headers say is asking.
func (e *env) pinned(headers ...string) string {
	e.t.Helper()
	w := e.do("GET", "/api/lists", nil, headers...)
	if w.Code != http.StatusOK {
		e.t.Fatalf("GET /api/lists: %d %s", w.Code, w.Body.String())
	}
	var lists []struct {
		Name   string `json:"name"`
		Pinned *bool  `json:"pinned"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &lists); err != nil {
		e.t.Fatal(err)
	}
	out := []string{}
	for _, l := range lists {
		if l.Pinned == nil {
			e.t.Fatalf("list %q does not say whether it is pinned: %s", l.Name, w.Body.String())
		}
		if *l.Pinned {
			out = append(out, l.Name)
		}
	}
	return strings.Join(out, ", ")
}

func TestPinsAPI(t *testing.T) {
	e := newEnv(t)
	e.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Trip"}) // 1
	e.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Camp"}) // 2
	other := testdb.AddUser(t, e.st.Pool, "Jordan")
	if got := e.pinned(); got != "" {
		t.Fatalf("pinned to begin with: %s", got)
	}
	// Twice is the same as once.
	for range 2 {
		if status, _, raw := e.call("PUT", "/api/lists/1/pin", nil); status != http.StatusOK || raw != `{"pinned":true}` {
			t.Fatalf("PUT pin: %d %s", status, raw)
		}
	}
	if got := e.pinned(); got != "Trip" {
		t.Fatalf("pinned: %q, want Trip", got)
	}
	e.fails(http.StatusNotFound, "PUT", "/api/lists/99/pin", nil, "not found")
	e.fails(http.StatusNotFound, "DELETE", "/api/lists/99/pin", nil, "not found")

	// Another user has pins of their own.
	e.behindPortal()
	session := func(id int64) []string {
		return []string{"X-Burrow-Auth: session", "X-Burrow-User: " + fmt.Sprint(id)}
	}
	if got := e.pinned(session(other)...); got != "" {
		t.Fatalf("Jordan's pins: %q, want none", got)
	}
	if w := e.do("PUT", "/api/lists/2/pin", nil, session(other)...); w.Code != http.StatusOK {
		t.Fatalf("Jordan's PUT pin: %d %s", w.Code, w.Body.String())
	}
	for range 2 {
		if w := e.do("DELETE", "/api/lists/1/pin", nil, session(e.user)...); w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"pinned":false}` {
			t.Fatalf("DELETE pin: %d %s", w.Code, w.Body.String())
		}
	}
	if mine, theirs := e.pinned(session(e.user)...), e.pinned(session(other)...); mine != "" || theirs != "Camp" {
		t.Fatalf("pinned: %q and Jordan's %q; want none and Camp", mine, theirs)
	}
	// A user the portal has deleted meanwhile pins nothing.
	if w := e.do("PUT", "/api/lists/1/pin", nil, session(9999)...); w.Code != http.StatusUnauthorized {
		t.Errorf("a deleted user's PUT pin: %d %s, want 401", w.Code, w.Body.String())
	}
}

func TestPrefsAPI(t *testing.T) {
	e := newEnv(t)
	prefs := func() any { t.Helper(); return e.obj(http.StatusOK, "GET", "/api/me", nil)["prefs"] }
	if got := prefs(); !reflect.DeepEqual(got, any(jmap{"sticky_headings": true})) {
		t.Fatalf("the defaults: %v", got)
	}
	if status, _, raw := e.call("PATCH", "/api/me/prefs", `{"sticky_headings": false}`); status != http.StatusOK || raw != `{"prefs":{"sticky_headings":false}}` {
		t.Fatalf("PATCH /api/me/prefs: %d %s", status, raw)
	}
	e.fails(http.StatusBadRequest, "PATCH", "/api/me/prefs", `{"sticky_headings": "no"}`, "sticky_headings must be true or false")
	e.fails(http.StatusBadRequest, "PATCH", "/api/me/prefs", `{"sticky_headings": null}`, "sticky_headings must be true or false")
	e.fails(http.StatusBadRequest, "PATCH", "/api/me/prefs", `{"dark_mode": true}`, `unknown field "dark_mode"`)
	e.fails(http.StatusBadRequest, "PATCH", "/api/me/prefs", `[]`, "invalid JSON body")
	if got := prefs(); !reflect.DeepEqual(got, any(jmap{"sticky_headings": false})) {
		t.Fatalf("after the change and the refused ones: %v", got)
	}
}

func TestUsersAndOwnersAPI(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	jordan := testdb.AddUser(t, e.st.Pool, "jordan")
	var joint int64
	if err := e.st.Pool.QueryRow(ctx, `INSERT INTO Users (Name, Color, Is_Virtual) VALUES ('Joint', '#4e79a7', true) RETURNING ID`).Scan(&joint); err != nil {
		t.Fatal(err)
	}
	// Every user, by name, the virtual one among them; and nothing else about them.
	want := []any{
		jmap{"id": float64(joint), "name": "Joint", "color": "#4e79a7"},
		jmap{"id": float64(jordan), "name": "jordan", "color": nil},
		jmap{"id": float64(e.user), "name": "Tester", "color": nil},
	}
	if got := e.obj(http.StatusOK, "GET", "/api/ref", nil)["users"]; !reflect.DeepEqual(got, any(want)) {
		t.Fatalf("the users:\n got  %v\n want %v", got, want)
	}

	e.obj(http.StatusCreated, "POST", "/api/ref/item_categories", jmap{"name": "Gear"})
	item := e.obj(http.StatusCreated, "POST", "/api/ref/items", jmap{"name": "tent", "item_category_id": 1, "owner_id": joint})
	if item["owner_id"] != float64(joint) {
		t.Fatalf("POST an item with an owner: %v", item)
	}
	if got := e.obj(http.StatusOK, "PATCH", "/api/ref/items/1", jmap{"name": "Tent"}); got["owner_id"] != float64(joint) {
		t.Fatalf("PATCH leaves the owner alone: %v", got)
	}
	e.fails(http.StatusBadRequest, "PATCH", "/api/ref/items/1", jmap{"owner_id": 999}, "owner_id: there is no user 999")
	e.fails(http.StatusBadRequest, "POST", "/api/ref/items", jmap{"name": "lamp", "item_category_id": 1, "owner_id": 999}, "owner_id: there is no user 999")
	if got := e.obj(http.StatusOK, "PATCH", "/api/ref/items/1", jmap{"owner_id": nil}); got["owner_id"] != nil {
		t.Fatalf("PATCH null: %v", got)
	}
}
