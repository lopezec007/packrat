package api_test

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"testing"

	"packrat/internal/testdb"
)

// GET /api/me names the user the portal says the request is from, and
// without the portal's word (or the dev user) nothing but the version
// answers.
func TestMe(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	if _, err := e.st.Pool.Exec(ctx, `UPDATE Users SET Color = '#4e79a7', Is_Admin = true, Password_Hash = 'not for packrat' WHERE ID = $1`, e.user); err != nil {
		t.Fatal(err)
	}
	other := testdb.AddUser(t, e.st.Pool, "Jordan")

	// In development every request is the dev user's.
	got := e.must(http.StatusOK, "GET", "/api/me", nil).(jmap)
	me, _ := got["user"].(jmap)
	if len(got) != 2 || !reflect.DeepEqual(got["prefs"], jmap{"sticky_headings": true}) || len(me) != 4 || me["id"] != float64(e.user) || me["name"] != "Tester" || me["color"] != "#4e79a7" || me["is_admin"] != true {
		t.Fatalf("the dev user: %v", got)
	}

	// Behind the portal it is whoever the portal says.
	e.behindPortal()
	session := func(id int64) []string {
		return []string{"X-Burrow-Auth: session", "X-Burrow-User: " + fmt.Sprint(id)}
	}
	w := e.do("GET", "/api/me", nil, session(other)...)
	if w.Code != http.StatusOK || w.Body.String() != fmt.Sprintf(`{"prefs":{"sticky_headings":true},"user":{"id":%d,"name":"Jordan","color":null,"is_admin":false}}`+"\n", other) {
		t.Errorf("Jordan: %d %s", w.Code, w.Body.String())
	}
	if w := e.do("GET", "/api/me", nil, session(e.user)...); w.Code != http.StatusOK {
		t.Errorf("Tester: %d %s", w.Code, w.Body.String())
	}
	if w := e.do("GET", "/api/lists", nil, session(other)...); w.Code != http.StatusOK {
		t.Errorf("GET /api/lists with a session: %d %s", w.Code, w.Body.String())
	}

	// Nobody: no headers, or a user deleted in the portal meanwhile.
	for name, headers := range map[string][]string{
		"no identity":    nil,
		"a deleted user": session(9999),
	} {
		if w := e.do("GET", "/api/me", nil, headers...); w.Code != http.StatusUnauthorized {
			t.Errorf("%s: status %d %s, want 401", name, w.Code, w.Body.String())
		}
	}
	// Without an identity nothing is served, read or write...
	for _, r := range [][2]string{{"GET", "/api/lists"}, {"GET", "/api/ref"}, {"POST", "/api/lists"}, {"DELETE", "/api/lists/1"}, {"GET", "/api/nope"}} {
		if w := e.do(r[0], r[1], nil); w.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without an identity: %d %s, want 401", r[0], r[1], w.Code, w.Body.String())
		}
	}
	// ...but the version (the portal asks for it to see what runs).
	if w := e.do("GET", "/api/version", nil); w.Code != http.StatusOK {
		t.Errorf("GET /api/version without an identity: %d", w.Code)
	}

	// An API token is a program, and Packrat has nothing for programs.
	token := []string{"X-Burrow-Auth: token", "X-Burrow-Token: some-program"}
	for _, r := range [][2]string{{"GET", "/api/lists"}, {"GET", "/api/ref"}, {"POST", "/api/lists"}, {"PATCH", "/api/me/prefs"}, {"PUT", "/api/lists/1/pin"}} {
		if w := e.do(r[0], r[1], nil, token...); w.Code != http.StatusForbidden {
			t.Errorf("%s %s with a token: %d %s, want 403", r[0], r[1], w.Code, w.Body.String())
		}
	}
	if w := e.do("GET", "/api/me", nil, token...); w.Code != http.StatusUnauthorized {
		t.Errorf("GET /api/me with a token: %d %s, want 401 (a token is no one)", w.Code, w.Body.String())
	}
	if w := e.do("GET", "/api/version", nil, token...); w.Code != http.StatusOK {
		t.Errorf("GET /api/version with a token: %d", w.Code)
	}
}
