package api_test

import (
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// listAPI is the API over a database with a small library, made through
// the API itself: three containers and three things that are not. The bag
// has two compartments (a lid and a pocket) and the car one (a boot).
type listAPI struct {
	*env
	car, bag, kit      float64 // containers
	socks, comb, towel float64
	lid, pocket, boot  float64 // compartments
	itemName           map[float64]string
	compartmentName    map[float64]string
}

// The seeded statuses.
const (
	stored  = 1.0
	packed  = 2.0
	missing = 3.0
)

func newListAPI(t *testing.T) *listAPI {
	t.Helper()
	a := &listAPI{env: newEnv(t), itemName: map[float64]string{}, compartmentName: map[float64]string{}}
	cat := a.obj(http.StatusCreated, "POST", "/api/ref/item_categories", jmap{"name": "Gear"})["id"]
	item := func(name string, container bool) float64 {
		t.Helper()
		id := a.obj(http.StatusCreated, "POST", "/api/ref/items", jmap{
			"name": name, "item_category_id": cat, "is_container": container,
		})["id"].(float64)
		a.itemName[id] = name
		return id
	}
	a.car, a.bag, a.kit = item("car", true), item("bag", true), item("kit", true)
	a.socks, a.comb, a.towel = item("socks", false), item("comb", false), item("towel", false)
	compartment := func(container float64, name string) float64 {
		t.Helper()
		id := a.obj(http.StatusCreated, "POST", "/api/ref/compartments", jmap{"item_id": container, "name": name})["id"].(float64)
		a.compartmentName[id] = name
		return id
	}
	a.lid, a.pocket, a.boot = compartment(a.bag, "lid"), compartment(a.bag, "pocket"), compartment(a.car, "boot")
	return a
}

// list makes a list through the API and returns its id.
func (a *listAPI) list(name string) float64 {
	a.t.Helper()
	return a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": name})["id"].(float64)
}

// add puts an item on a list (container 0 = the top level), with any other
// fields, and returns the new row's id.
func (a *listAPI) add(list, item, container float64, extra jmap) float64 {
	a.t.Helper()
	body := jmap{"item_id": item}
	if container != 0 {
		body["container_id"] = container
	}
	for k, v := range extra {
		body[k] = v
	}
	return a.obj(http.StatusCreated, "POST", fmt.Sprintf("/api/lists/%v/contents", list), body)["id"].(float64)
}

// places lists a list's rows in order as "socks in bag", or "socks in
// bag/lid" when in a compartment ("bag" at the top level).
func (a *listAPI) places(list float64) []string {
	a.t.Helper()
	out := []string{}
	for _, r := range a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", list), nil)["contents"].([]any) {
		row := r.(jmap)
		s := a.itemName[row["item_id"].(float64)]
		if c, ok := row["container_id"].(float64); ok {
			s += " in " + a.itemName[c]
		}
		if c, ok := row["compartment_id"].(float64); ok {
			s += "/" + a.compartmentName[c]
		}
		out = append(out, s)
	}
	return out
}

func (a *listAPI) wantPlaces(list float64, want ...string) {
	a.t.Helper()
	if want == nil {
		want = []string{}
	}
	if got := a.places(list); !reflect.DeepEqual(got, want) {
		a.t.Fatalf("list %v:\n got  %q\n want %q", list, got, want)
	}
}

// ---------------------------------------------------------------- lists

// Every route's response has the documented shape: every key, nothing more,
// with nulls and empty arrays where there is nothing.
func TestListsAPIShapes(t *testing.T) {
	a := newListAPI(t)
	if status, _, raw := a.call("GET", "/api/lists", nil); status != http.StatusOK || raw != `[]` {
		t.Fatalf("no lists: %d %s", status, raw)
	}

	status, _, raw := a.call("POST", "/api/lists", jmap{"name": "  Trip "})
	if status != http.StatusCreated || raw != `{"id":1,"name":"Trip","list_category_id":null,"list_status_id":null,"root_id":null,"comments":null,"rows":0,"status_counts":{},"links":[],"linked_by":0,"contents":[],"linked":[]}` {
		t.Fatalf("POST /api/lists: %d %s", status, raw)
	}
	basics := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Basics", "sources": []int{}})
	if basics["id"] != 2.0 || basics["rows"] != 0.0 {
		t.Fatalf("POST with no sources: %v", basics)
	}

	// A row with nothing optional, and one with everything.
	bare := a.obj(http.StatusCreated, "POST", "/api/lists/1/contents", jmap{"item_id": a.bag})
	wantBare := jmap{"id": 1.0, "list_id": 1.0, "parent_id": nil, "container_id": nil, "compartment_id": nil, "item_id": a.bag, "quantity": 1.0, "unit": nil, "status_id": stored, "notes": nil}
	if !reflect.DeepEqual(bare, wantBare) {
		t.Fatalf("POST a bare row:\n got  %v\n want %v", bare, wantBare)
	}
	full := a.obj(http.StatusCreated, "POST", "/api/lists/1/contents",
		jmap{"item_id": a.socks, "container_id": a.bag, "compartment_id": a.lid, "quantity": 3, "unit": " pairs ", "status_id": packed, "notes": "wool"})
	wantFull := jmap{"id": 2.0, "list_id": 1.0, "parent_id": 1.0, "container_id": a.bag, "compartment_id": a.lid, "item_id": a.socks, "quantity": 3.0, "unit": "pairs", "status_id": packed, "notes": "wool"}
	if !reflect.DeepEqual(full, wantFull) {
		t.Fatalf("POST a full row:\n got  %v\n want %v", full, wantFull)
	}

	// The list with its contents; status counts are keyed by status id.
	wantList := jmap{"id": 1.0, "name": "Trip", "list_category_id": nil, "list_status_id": nil, "root_id": nil, "comments": nil, "rows": 2.0,
		"status_counts": jmap{"1": 1.0, "2": 1.0}, "links": []any{}, "linked_by": 0.0, "contents": []any{wantBare, wantFull}, "linked": []any{}}
	if got := a.obj(http.StatusOK, "GET", "/api/lists/1", nil); !reflect.DeepEqual(got, wantList) {
		t.Fatalf("GET /api/lists/1:\n got  %v\n want %v", got, wantList)
	}
	// The listing has the summaries, by name, without the contents.
	wantAll := []any{
		jmap{"id": 2.0, "name": "Basics", "list_category_id": nil, "list_status_id": nil, "root_id": nil, "comments": nil, "rows": 0.0, "status_counts": jmap{}, "links": []any{}, "linked_by": 0.0, "pinned": false},
		jmap{"id": 1.0, "name": "Trip", "list_category_id": nil, "list_status_id": nil, "root_id": nil, "comments": nil, "rows": 2.0, "status_counts": jmap{"1": 1.0, "2": 1.0}, "links": []any{}, "linked_by": 0.0, "pinned": false},
	}
	if got := a.arr(http.StatusOK, "GET", "/api/lists", nil); !reflect.DeepEqual(got, wantAll) {
		t.Fatalf("GET /api/lists:\n got  %v\n want %v", got, wantAll)
	}

	// PATCH of a list and POST of its statuses return the list as GET does.
	wantList["name"] = "Road Trip"
	if got := a.obj(http.StatusOK, "PATCH", "/api/lists/1", jmap{"name": "Road Trip"}); !reflect.DeepEqual(got, wantList) {
		t.Fatalf("PATCH /api/lists/1:\n got  %v\n want %v", got, wantList)
	}
	wantBare["status_id"], wantFull["status_id"], wantList["status_counts"] = missing, missing, jmap{"3": 2.0}
	if got := a.obj(http.StatusOK, "POST", "/api/lists/1/statuses", jmap{"status_id": missing}); !reflect.DeepEqual(got, wantList) {
		t.Fatalf("POST /api/lists/1/statuses:\n got  %v\n want %v", got, wantList)
	}
	// PATCH of a row returns the row.
	wantFull["quantity"] = 4.0
	if got := a.obj(http.StatusOK, "PATCH", "/api/contents/2", jmap{"quantity": 4}); !reflect.DeepEqual(got, wantFull) {
		t.Fatalf("PATCH /api/contents/2:\n got  %v\n want %v", got, wantFull)
	}
	// The preview is one count.
	if status, _, raw := a.call("POST", "/api/lists/preview", jmap{"sources": []int{1, 2}}); status != http.StatusOK || raw != `{"rows":2,"linked":0}` {
		t.Fatalf("POST /api/lists/preview: %d %s", status, raw)
	}
	// Deletes answer 204 with no body.
	a.gone("DELETE", "/api/contents/2")
	a.gone("DELETE", "/api/lists/2")
	a.gone("DELETE", "/api/lists/1")
	if status, _, raw := a.call("GET", "/api/lists", nil); status != http.StatusOK || raw != `[]` {
		t.Fatalf("no lists again: %d %s", status, raw)
	}
}

func TestListsAPICreateFromSources(t *testing.T) {
	a := newListAPI(t)
	camp := a.list("Camping")
	a.add(camp, a.car, 0, jmap{"status_id": packed})
	a.add(camp, a.bag, a.car, nil)
	a.add(camp, a.socks, a.bag, jmap{"quantity": 2, "status_id": missing})
	a.add(camp, a.towel, a.car, nil)
	city := a.list("City Break")
	a.add(city, a.bag, 0, jmap{"status_id": packed})
	a.add(city, a.socks, a.bag, jmap{"quantity": 5, "status_id": packed})
	a.add(city, a.comb, a.bag, nil)

	// The preview counts the rows the new list would have.
	preview := func(sources ...float64) float64 {
		t.Helper()
		p := a.obj(http.StatusOK, "POST", "/api/lists/preview", jmap{"sources": sources})
		if !reflect.DeepEqual(jsonKeys(p), []string{"linked", "rows"}) || p["linked"] != 0.0 {
			t.Fatalf("preview %v: %v", sources, p)
		}
		return p["rows"].(float64)
	}
	for _, c := range []struct {
		sources []float64
		rows    float64
	}{{[]float64{camp, city}, 5}, {[]float64{city, camp}, 5}, {[]float64{camp}, 4}, {[]float64{city, city}, 3}, {[]float64{}, 0}, {nil, 0}} {
		if got := preview(c.sources...); got != c.rows {
			t.Fatalf("preview of %v: %v rows, want %v", c.sources, got, c.rows)
		}
	}
	if got := a.obj(http.StatusOK, "POST", "/api/lists/preview", jmap{}); !reflect.DeepEqual(got, jmap{"rows": 0.0, "linked": 0.0}) {
		t.Fatalf("preview without sources: %v", got)
	}

	// Creating makes just that: everything on either list.
	both := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Both", "sources": []float64{camp, city}})
	id := both["id"].(float64)
	a.wantPlaces(id, "car", "bag in car", "socks in bag", "towel in car", "comb in bag")
	if both["rows"] != 5.0 || len(both["contents"].([]any)) != 5 ||
		!reflect.DeepEqual(both["status_counts"], jmap{"1": 5.0}) {
		t.Fatalf("both: %v", both)
	}
	// Every row starts at the first status, whatever status it has on its
	// list, and the larger quantity wins.
	rows := both["contents"].([]any)
	if car, socks, comb := rows[0].(jmap), rows[2].(jmap), rows[4].(jmap); car["status_id"] != stored ||
		socks["status_id"] != stored || socks["quantity"] != 5.0 || comb["status_id"] != stored || car["list_id"] != id {
		t.Fatalf("rows of both: %v", rows)
	}
	// The sources count in the order given: the other way round the bag
	// stays at the top level, where the first list has it.
	reversed := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Reversed", "sources": []float64{city, camp}})
	a.wantPlaces(reversed["id"].(float64), "bag", "socks in bag", "comb in bag", "car", "towel in car")
	if reversed["rows"] != 5.0 || !reflect.DeepEqual(reversed["status_counts"], jmap{"1": 5.0}) {
		t.Fatalf("reversed: %v", reversed)
	}

	// There is one way to combine lists: "mode" is not a field.
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "New", "sources": []float64{camp, city}, "mode": "union"}, `unknown field "mode"`)
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "New", "sources": []float64{camp, 999}}, "sources: there is no list 999")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "New", "sources": []float64{40000}}, "sources: there is no list 40000")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": " ", "sources": []float64{camp}}, "name is required")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"sources": []float64{camp}}, "name is required")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": strings.Repeat("n", 128)}, "name is too long")
	a.fails(http.StatusConflict, "POST", "/api/lists", jmap{"name": "Camping"}, "there is already a list with that name")
	a.fails(http.StatusConflict, "POST", "/api/lists", jmap{"name": "Both", "sources": []float64{camp}}, "there is already a list with that name")
	a.fails(http.StatusBadRequest, "POST", "/api/lists/preview", jmap{"sources": []float64{camp, 999}}, "sources: there is no list 999")
	if got := names(a.arr(http.StatusOK, "GET", "/api/lists", nil)); !reflect.DeepEqual(got, []string{"Both", "Camping", "City Break", "Reversed"}) {
		t.Fatalf("lists: %v", got)
	}
}

func TestListsAPIImport(t *testing.T) {
	a := newListAPI(t)
	camp := a.list("Camping")
	a.add(camp, a.car, 0, jmap{"status_id": packed})
	a.add(camp, a.bag, a.car, nil)
	a.add(camp, a.socks, a.bag, jmap{"quantity": 5, "status_id": missing})
	a.add(camp, a.towel, a.car, jmap{"status_id": packed})
	city := a.list("City Break")
	a.add(city, a.bag, 0, jmap{"status_id": packed})
	a.add(city, a.socks, a.bag, jmap{"quantity": 3, "status_id": packed})
	a.add(city, a.comb, a.bag, jmap{"compartment_id": a.lid, "status_id": packed})
	trip := a.list("Trip")
	a.add(trip, a.bag, 0, jmap{"status_id": packed})
	socks := a.add(trip, a.socks, a.bag, jmap{"quantity": 2, "status_id": packed, "compartment_id": a.pocket})
	url := fmt.Sprintf("/api/lists/%v/import", trip)

	// The preview counts, and changes nothing.
	p := a.obj(http.StatusOK, "POST", url+"/preview", jmap{"sources": []float64{camp, city}})
	if !reflect.DeepEqual(p, jmap{"added": 3.0, "raised": 1.0, "linked": 0.0}) {
		t.Fatalf("preview: %v", p)
	}
	a.wantPlaces(trip, "bag", "socks in bag/pocket")

	// The import does what the preview said and returns the list.
	got := a.obj(http.StatusOK, "POST", url, jmap{"sources": []float64{camp, city}})
	if !reflect.DeepEqual(jsonKeys(got), []string{"added", "linked", "list", "raised"}) || got["added"] != 3.0 || got["raised"] != 1.0 || got["linked"] != 0.0 {
		t.Fatalf("import: %v", got)
	}
	list := got["list"].(jmap)
	if !reflect.DeepEqual(list, a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil)) {
		t.Fatalf("the list returned is not the list: %v", list)
	}
	// The bag stays at the top level and the socks in its pocket, as the
	// list has them, packed as they were; the socks are as many as the
	// camping list's. What is new starts at the first status.
	a.wantPlaces(trip, "bag", "socks in bag/pocket", "car", "towel in car", "comb in bag/lid")
	rows := list["contents"].([]any)
	if s, car, towel, comb := rows[1].(jmap), rows[2].(jmap), rows[3].(jmap), rows[4].(jmap); s["id"] != socks || s["quantity"] != 5.0 || s["status_id"] != packed ||
		car["status_id"] != stored || towel["status_id"] != stored || comb["status_id"] != stored || comb["list_id"] != trip {
		t.Fatalf("rows after the import: %v", rows)
	}
	if list["rows"] != 5.0 || list["name"] != "Trip" {
		t.Fatalf("list after the import: %v", list)
	}
	// The sources are untouched.
	a.wantPlaces(camp, "car", "bag in car", "socks in bag", "towel in car")
	a.wantPlaces(city, "bag", "socks in bag", "comb in bag/lid")
	// Again: nothing to do.
	if again := a.obj(http.StatusOK, "POST", url, jmap{"sources": []float64{city, camp}}); again["added"] != 0.0 || again["raised"] != 0.0 {
		t.Fatalf("second import: %v", again)
	}

	for _, u := range []string{url, url + "/preview"} {
		a.fails(http.StatusBadRequest, "POST", u, jmap{}, "sources: name at least one list to import")
		a.fails(http.StatusBadRequest, "POST", u, jmap{"sources": []float64{}}, "sources: name at least one list to import")
		a.fails(http.StatusBadRequest, "POST", u, jmap{"sources": []float64{camp, trip}}, "a list cannot be imported into itself")
		a.fails(http.StatusBadRequest, "POST", u, jmap{"sources": []float64{camp, 999}}, "sources: there is no list 999")
		a.fails(http.StatusBadRequest, "POST", u, jmap{"sources": []float64{camp}, "mode": "union"}, `unknown field "mode"`)
	}
	a.fails(http.StatusNotFound, "POST", "/api/lists/999/import", jmap{"sources": []float64{camp}}, "")
	a.fails(http.StatusNotFound, "POST", "/api/lists/999/import/preview", jmap{"sources": []float64{camp}}, "")
	a.wantPlaces(trip, "bag", "socks in bag/pocket", "car", "towel in car", "comb in bag/lid")
}

func TestListsAPIPatchAndDelete(t *testing.T) {
	a := newListAPI(t)
	trip := a.list("Trip")
	a.list("Other")
	a.add(trip, a.bag, 0, nil)
	a.add(trip, a.socks, a.bag, nil)
	path := fmt.Sprintf("/api/lists/%v", trip)

	// Partial: a key that is absent is left alone.
	d := a.obj(http.StatusOK, "PATCH", path, jmap{"comments": "Leave by 8."})
	if d["name"] != "Trip" || d["comments"] != "Leave by 8." || d["rows"] != 2.0 {
		t.Fatalf("PATCH the comments: %v", d)
	}
	d = a.obj(http.StatusOK, "PATCH", path, jmap{"name": " Road Trip "})
	if d["name"] != "Road Trip" || d["comments"] != "Leave by 8." {
		t.Fatalf("PATCH the name: %v", d)
	}
	d = a.obj(http.StatusOK, "PATCH", path, jmap{})
	if d["name"] != "Road Trip" || d["comments"] != "Leave by 8." || len(d["contents"].([]any)) != 2 {
		t.Fatalf("PATCH nothing: %v", d)
	}
	d = a.obj(http.StatusOK, "PATCH", path, jmap{"name": "Trip", "comments": nil})
	if d["name"] != "Trip" || d["comments"] != nil {
		t.Fatalf("PATCH both: %v", d)
	}

	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"name": ""}, "name is required")
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"name": nil}, "name is required")
	// There is no template flag (a list is a template by its category):
	// sending one is refused, on its own or with other fields.
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"is_template": true}, `unknown field "is_template" for a list`)
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"name": "Renamed", "is_template": false}, `unknown field "is_template" for a list`)
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "Template", "is_template": true}, `unknown field "is_template"`)
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"name": strings.Repeat("n", 128)}, "name is too long")
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"sources": []int{1}}, `unknown field "sources" for a list`)
	a.fails(http.StatusConflict, "PATCH", path, jmap{"name": "Other"}, "there is already a list with that name")
	if d = a.obj(http.StatusOK, "GET", path, nil); d["name"] != "Trip" || d["comments"] != nil {
		t.Fatalf("after the refused PATCHes: %v", d)
	}

	// Deleting a list takes its contents; the library stays.
	a.gone("DELETE", path)
	a.fails(http.StatusNotFound, "GET", path, nil, "not found")
	a.fails(http.StatusNotFound, "DELETE", path, nil, "not found")
	a.fails(http.StatusNotFound, "PATCH", path, jmap{"name": "Back"}, "not found")
	a.fails(http.StatusNotFound, "PATCH", "/api/contents/1", jmap{"quantity": 2}, "not found")
	if got := names(a.arr(http.StatusOK, "GET", "/api/lists", nil)); !reflect.DeepEqual(got, []string{"Other"}) {
		t.Fatalf("lists after the delete: %v", got)
	}
	items := a.arr(http.StatusOK, "GET", "/api/ref/items", nil)
	if len(items) != 6 {
		t.Fatalf("%d items in the library after the delete, want 6", len(items))
	}
	for _, it := range items {
		if it.(jmap)["list_count"] != 0.0 {
			t.Fatalf("an item is still on a list: %v", it)
		}
	}
}

// A list's comments, and an item's comments and warnings: optional text,
// null when there is none.
func TestCommentsAndWarningsAPI(t *testing.T) {
	a := newListAPI(t)
	trip := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Trip", "comments": "  Booked for the 14th.\nThe car needs its roof box.  "})
	if trip["comments"] != "Booked for the 14th.\nThe car needs its roof box." {
		t.Fatalf("POST a list with comments: %v", trip)
	}
	path := fmt.Sprintf("/api/lists/%v", trip["id"])
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"name": "Road Trip"}); d["comments"] != trip["comments"] {
		t.Fatalf("PATCH of the name changed the comments: %v", d)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"comments": "Leave by 8."}); d["comments"] != "Leave by 8." || d["name"] != "Road Trip" {
		t.Fatalf("PATCH the comments: %v", d)
	}
	if l := a.arr(http.StatusOK, "GET", "/api/lists", nil)[0].(jmap); l["comments"] != "Leave by 8." {
		t.Fatalf("the comments in the listing: %v", l)
	}
	for _, none := range []any{"", "   ", nil} {
		a.obj(http.StatusOK, "PATCH", path, jmap{"comments": "again"})
		if d := a.obj(http.StatusOK, "PATCH", path, jmap{"comments": none}); d["comments"] != nil {
			t.Fatalf("PATCH the comments to %q: %v", none, d)
		}
	}
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"comments": strings.Repeat("c", 4001)}, "comments is too long (at most 4000 characters)")
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"comments": 7}, "comments must be text")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "Long", "comments": strings.Repeat("c", 4001)}, "comments is too long")
	a.obj(http.StatusOK, "PATCH", path, jmap{"comments": strings.Repeat("é", 4000)})
	// A list made from another does not take its comments.
	if c := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Copy", "sources": []any{trip["id"]}}); c["comments"] != nil {
		t.Fatalf("a copy took its source's comments: %v", c)
	}

	// Items: both fields are optional, on create and after.
	item := fmt.Sprintf("/api/ref/items/%v", a.socks)
	got := a.obj(http.StatusOK, "PATCH", item, jmap{"warnings": " Prohibited in carry-on baggage ", "comments": "The grey pair is the warm one.\nWash cold."})
	if got["warnings"] != "Prohibited in carry-on baggage" || got["comments"] != "The grey pair is the warm one.\nWash cold." || got["name"] != "socks" {
		t.Fatalf("PATCH an item's warnings and comments: %v", got)
	}
	if got = a.obj(http.StatusOK, "PATCH", item, jmap{"name": "Socks"}); got["warnings"] != "Prohibited in carry-on baggage" || got["comments"] == nil {
		t.Fatalf("PATCH of the name changed them: %v", got)
	}
	if got = a.obj(http.StatusOK, "PATCH", item, jmap{"warnings": "", "comments": nil}); got["warnings"] != nil || got["comments"] != nil {
		t.Fatalf("PATCH them away: %v", got)
	}
	a.fails(http.StatusBadRequest, "PATCH", item, jmap{"warnings": strings.Repeat("w", 256)}, "warnings is too long (at most 255 characters)")
	a.fails(http.StatusBadRequest, "PATCH", item, jmap{"comments": strings.Repeat("c", 2001)}, "comments is too long (at most 2000 characters)")
	a.fails(http.StatusBadRequest, "PATCH", item, jmap{"warnings": true}, "warnings must be text")
	cat := a.arr(http.StatusOK, "GET", "/api/ref/item_categories", nil)[0].(jmap)["id"]
	knife := a.obj(http.StatusCreated, "POST", "/api/ref/items", jmap{"name": "Knife", "item_category_id": cat, "warnings": "Not in the cabin"})
	if knife["warnings"] != "Not in the cabin" || knife["comments"] != nil {
		t.Fatalf("POST an item with a warning: %v", knife)
	}
}

func TestItemListsAPI(t *testing.T) {
	a := newListAPI(t)
	trip := a.list("Trip")
	a.add(trip, a.bag, 0, nil)
	a.add(trip, a.socks, a.bag, nil)
	a.add(trip, a.socks, 0, jmap{"notes": "spare"})
	tpl := a.obj(http.StatusCreated, "POST", "/api/ref/list_categories", jmap{"name": "Template"})["id"]
	camp := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Camping", "list_category_id": tpl})["id"].(float64)
	a.add(camp, a.socks, 0, nil)

	// By name, each with its category (null for none).
	got := a.arr(http.StatusOK, "GET", fmt.Sprintf("/api/items/%v/lists", a.socks), nil)
	want := []any{
		jmap{"id": camp, "name": "Camping", "list_category_id": tpl, "entries": 1.0},
		jmap{"id": trip, "name": "Trip", "list_category_id": nil, "entries": 2.0},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("lists of the socks:\n got  %v\n want %v", got, want)
	}
	// An item on no list: an empty array.
	if status, _, raw := a.call("GET", fmt.Sprintf("/api/items/%v/lists", a.comb), nil); status != http.StatusOK || raw != `[]` {
		t.Fatalf("lists of the comb: %d %s", status, raw)
	}
	a.fails(http.StatusNotFound, "GET", "/api/items/9999/lists", nil, "")
	a.fails(http.StatusNotFound, "GET", "/api/items/3000000000/lists", nil, "")
	a.fails(http.StatusNotFound, "GET", "/api/items/socks/lists", nil, "")
}

// A list is put in a category when it is made or with PATCH; the categories
// themselves are a reference table.
func TestListsAPICategories(t *testing.T) {
	a := newListAPI(t)
	trips := a.obj(http.StatusCreated, "POST", "/api/ref/list_categories", jmap{"name": " Trips "})
	if !reflect.DeepEqual(trips, jmap{"id": 1.0, "name": "Trips", "list_count": 0.0}) {
		t.Fatalf("POST a list category: %v", trips)
	}
	work := a.obj(http.StatusCreated, "POST", "/api/ref/list_categories", jmap{"name": "Work"})["id"]
	a.fails(http.StatusConflict, "POST", "/api/ref/list_categories", jmap{"name": "Trips"}, "there is already a list category with that name")
	a.fails(http.StatusBadRequest, "POST", "/api/ref/list_categories", jmap{"name": ""}, "name")

	// A new list goes into the category named, or into none.
	paris := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Paris", "list_category_id": 1})
	if paris["list_category_id"] != 1.0 {
		t.Fatalf("POST a list in a category: %v", paris)
	}
	loose := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Loose", "list_category_id": nil})
	if v, ok := loose["list_category_id"]; !ok || v != nil {
		t.Fatalf("POST a list in no category: %v", loose)
	}
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "Nowhere", "list_category_id": 99}, "list_category_id: there is no list category 99")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "Nowhere", "list_category_id": 40000}, "list_category_id: there is no list category 40000")
	// A list made from another does not take its category along.
	if c := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Copy", "sources": []any{paris["id"]}}); c["list_category_id"] != nil {
		t.Fatalf("a copy took its source's category: %v", c)
	}

	// PATCH moves it, alone or with the other fields; null takes it out.
	path := fmt.Sprintf("/api/lists/%v", loose["id"])
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"list_category_id": work}); d["list_category_id"] != work || d["name"] != "Loose" {
		t.Fatalf("PATCH the category: %v", d)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"name": "Loose Ends"}); d["list_category_id"] != work {
		t.Fatalf("PATCH of the name moved the list: %v", d)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"list_category_id": 1, "comments": "Odds and ends"}); d["list_category_id"] != 1.0 || d["comments"] != "Odds and ends" {
		t.Fatalf("PATCH the category and the comments: %v", d)
	}
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"list_category_id": 99}, "list_category_id: there is no list category 99")
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"list_category_id": "Trips"}, "list_category_id")
	// The listing has each list's category, and each category its count.
	got := map[string]any{}
	for _, l := range a.arr(http.StatusOK, "GET", "/api/lists", nil) {
		got[l.(jmap)["name"].(string)] = l.(jmap)["list_category_id"]
	}
	if !reflect.DeepEqual(got, map[string]any{"Paris": 1.0, "Loose Ends": 1.0, "Copy": nil}) {
		t.Fatalf("categories in the listing: %v", got)
	}
	cats := a.arr(http.StatusOK, "GET", "/api/ref/list_categories", nil)
	if !reflect.DeepEqual(cats, []any{jmap{"id": 1.0, "name": "Trips", "list_count": 2.0}, jmap{"id": work, "name": "Work", "list_count": 0.0}}) {
		t.Fatalf("GET the list categories: %v", cats)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"list_category_id": nil}); d["list_category_id"] != nil {
		t.Fatalf("PATCH the category away: %v", d)
	}

	// A category is renamed; deleting it leaves its lists, in no category.
	if r := a.obj(http.StatusOK, "PATCH", "/api/ref/list_categories/1", jmap{"name": "Travel"}); r["name"] != "Travel" || r["list_count"] != 1.0 {
		t.Fatalf("rename a list category: %v", r)
	}
	a.gone("DELETE", "/api/ref/list_categories/1")
	if d := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", paris["id"]), nil); d["list_category_id"] != nil || d["name"] != "Paris" {
		t.Fatalf("the list after its category was deleted: %v", d)
	}
	a.fails(http.StatusNotFound, "DELETE", "/api/ref/list_categories/1", nil, "")
}

// A list is given a status (its own, not its entries') when it is made or
// with PATCH; the list statuses themselves are a reference table, each with
// an optional icon and colour.
func TestListsAPIListStatuses(t *testing.T) {
	a := newListAPI(t)
	wip := a.obj(http.StatusCreated, "POST", "/api/ref/list_statuses", jmap{"name": " In-Progress ", "icon": "progress-pencil", "color": "#F57C00"})
	path, _ := wip["icon_path"].(string)
	if !strings.HasPrefix(path, "M") || !reflect.DeepEqual(wip, jmap{"id": 1.0, "name": "In-Progress", "icon": "progress-pencil", "color": "#f57c00", "list_count": 0.0, "icon_path": path}) {
		t.Fatalf("POST a list status: %v", wip)
	}
	final := a.obj(http.StatusCreated, "POST", "/api/ref/list_statuses", jmap{"name": "Final"})
	if !reflect.DeepEqual(final, jmap{"id": 2.0, "name": "Final", "icon": nil, "color": nil, "list_count": 0.0, "icon_path": nil}) {
		t.Fatalf("POST a plain list status: %v", final)
	}
	a.obj(http.StatusCreated, "POST", "/api/ref/list_statuses", jmap{"name": "Abandoned"})
	a.fails(http.StatusConflict, "POST", "/api/ref/list_statuses", jmap{"name": "Final"}, "there is already a list status with that name")
	a.fails(http.StatusBadRequest, "POST", "/api/ref/list_statuses", jmap{"name": ""}, "name")
	a.fails(http.StatusBadRequest, "POST", "/api/ref/list_statuses", jmap{"name": "Other", "icon": "not-an-icon-name"}, "there is no icon")
	a.fails(http.StatusBadRequest, "POST", "/api/ref/list_statuses", jmap{"name": "Other", "color": "green"}, "must be a hex colour")
	// In the order they were made, not by name.
	if got := names(a.arr(http.StatusOK, "GET", "/api/ref/list_statuses", nil)); !reflect.DeepEqual(got, []string{"In-Progress", "Final", "Abandoned"}) {
		t.Fatalf("GET the list statuses: %v", got)
	}
	if got := names(a.obj(http.StatusOK, "GET", "/api/ref", nil)["list_statuses"].([]any)); !reflect.DeepEqual(got, []string{"In-Progress", "Final", "Abandoned"}) {
		t.Fatalf("GET /api/ref list_statuses: %v", got)
	}
	if r := a.obj(http.StatusOK, "PATCH", "/api/ref/list_statuses/2", jmap{"icon": "check-decagram", "color": "2E7D32"}); r["icon"] != "check-decagram" || r["color"] != "#2e7d32" || r["icon_path"] == nil {
		t.Fatalf("PATCH a list status's icon and colour: %v", r)
	}
	a.gone("DELETE", "/api/ref/list_statuses/3")

	// A new list has the status named, or none.
	paris := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Paris", "list_status_id": 1})
	if paris["list_status_id"] != 1.0 || paris["list_category_id"] != nil {
		t.Fatalf("POST a list with a status: %v", paris)
	}
	loose := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Loose", "list_status_id": nil})
	if v, ok := loose["list_status_id"]; !ok || v != nil {
		t.Fatalf("POST a list with no status: %v", loose)
	}
	if v, ok := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Bare"})["list_status_id"]; !ok || v != nil {
		t.Fatalf("POST a list without list_status_id: %v", v)
	}
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "Nowhere", "list_status_id": 3}, "list_status_id: there is no list status 3")
	a.fails(http.StatusBadRequest, "POST", "/api/lists", jmap{"name": "Nowhere", "list_status_id": 40000}, "list_status_id: there is no list status 40000")
	// A list made from another, or another imported into it, does not take its status along.
	copied := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Copy", "sources": []any{paris["id"]}})
	if copied["list_status_id"] != nil {
		t.Fatalf("a copy took its source's status: %v", copied)
	}
	if got := a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/import", copied["id"]), jmap{"sources": []any{paris["id"]}}); got["list"].(jmap)["list_status_id"] != nil {
		t.Fatalf("an import took its source's status: %v", got)
	}

	// PATCH sets it, alone or with the other fields; null clears it.
	path = fmt.Sprintf("/api/lists/%v", loose["id"])
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"list_status_id": 2}); d["list_status_id"] != 2.0 || d["name"] != "Loose" {
		t.Fatalf("PATCH the status: %v", d)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"name": "Loose Ends"}); d["list_status_id"] != 2.0 {
		t.Fatalf("PATCH of the name changed the status: %v", d)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"list_status_id": 1, "comments": "Odds and ends"}); d["list_status_id"] != 1.0 || d["comments"] != "Odds and ends" {
		t.Fatalf("PATCH the status and the comments: %v", d)
	}
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"list_status_id": 3}, "list_status_id: there is no list status 3")
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"list_status_id": "Final"}, "list_status_id")
	// The listing has each list's status, and each status its count.
	got := map[string]any{}
	for _, l := range a.arr(http.StatusOK, "GET", "/api/lists", nil) {
		got[l.(jmap)["name"].(string)] = l.(jmap)["list_status_id"]
	}
	if !reflect.DeepEqual(got, map[string]any{"Paris": 1.0, "Loose Ends": 1.0, "Bare": nil, "Copy": nil}) {
		t.Fatalf("statuses in the listing: %v", got)
	}
	counts := map[string]any{}
	for _, r := range a.arr(http.StatusOK, "GET", "/api/ref/list_statuses", nil) {
		counts[r.(jmap)["name"].(string)] = r.(jmap)["list_count"]
	}
	if !reflect.DeepEqual(counts, map[string]any{"In-Progress": 2.0, "Final": 0.0}) {
		t.Fatalf("list counts: %v", counts)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"list_status_id": nil}); d["list_status_id"] != nil || d["comments"] != "Odds and ends" {
		t.Fatalf("PATCH the status away: %v", d)
	}

	// Deleting a status a list has is not refused: the list has none.
	a.gone("DELETE", "/api/ref/list_statuses/1")
	if d := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", paris["id"]), nil); d["list_status_id"] != nil || d["name"] != "Paris" {
		t.Fatalf("the list after its status was deleted: %v", d)
	}
	a.fails(http.StatusNotFound, "DELETE", "/api/ref/list_statuses/1", nil, "")
}

func TestListsAPISetAllStatuses(t *testing.T) {
	a := newListAPI(t)
	trip, other := a.list("Trip"), a.list("Other")
	a.add(trip, a.bag, 0, nil)
	a.add(trip, a.socks, a.bag, jmap{"status_id": packed})
	a.add(trip, a.socks, 0, jmap{"status_id": missing})
	a.add(other, a.comb, 0, nil)
	path := fmt.Sprintf("/api/lists/%v/statuses", trip)

	d := a.obj(http.StatusOK, "POST", path, jmap{"status_id": packed})
	if d["id"] != trip || d["rows"] != 3.0 || !reflect.DeepEqual(d["status_counts"], jmap{"2": 3.0}) {
		t.Fatalf("POST statuses: %v", d)
	}
	for _, r := range d["contents"].([]any) {
		if r.(jmap)["status_id"] != packed {
			t.Fatalf("a row kept its status: %v", r)
		}
	}
	// The other list is not touched.
	if d := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", other), nil); !reflect.DeepEqual(d["status_counts"], jmap{"1": 1.0}) {
		t.Fatalf("the other list: %v", d)
	}

	a.fails(http.StatusBadRequest, "POST", path, jmap{"status_id": 99}, "status_id: there is no status 99")
	a.fails(http.StatusBadRequest, "POST", path, jmap{"status_id": 40000}, "status_id: there is no status 40000")
	a.fails(http.StatusBadRequest, "POST", path, jmap{}, "status_id is required")
	a.fails(http.StatusBadRequest, "POST", path, jmap{"status_id": nil}, "status_id is required")
	a.fails(http.StatusNotFound, "POST", "/api/lists/999/statuses", jmap{"status_id": packed}, "not found")
	if d := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil); !reflect.DeepEqual(d["status_counts"], jmap{"2": 3.0}) {
		t.Fatalf("after the refused requests: %v", d)
	}
}

// ---------------------------------------------------------------- contents

func TestContentsAPIAdd(t *testing.T) {
	a := newListAPI(t)
	trip, other := a.list("Trip"), a.list("Other")
	a.add(trip, a.car, 0, nil)
	a.add(trip, a.bag, a.car, nil)
	a.add(trip, a.socks, a.bag, nil)
	a.add(other, a.kit, 0, nil)
	path := fmt.Sprintf("/api/lists/%v/contents", trip)

	cases := []struct {
		status  int
		body    jmap
		mention string
	}{
		{400, jmap{}, "item_id is required"},
		{400, jmap{"item_id": nil}, "item_id is required"},
		{400, jmap{"item_id": 999}, "item_id: there is no item 999"},
		{400, jmap{"item_id": 3000000000}, "item_id: there is no item 3000000000"},
		{400, jmap{"item_id": a.comb, "quantity": 0}, "quantity must be a whole number from 1 up"},
		{400, jmap{"item_id": a.comb, "quantity": 2.5}, "quantity must be a whole number"},
		{400, jmap{"item_id": a.comb, "status_id": 99}, "status_id: there is no status 99"},
		{400, jmap{"item_id": a.comb, "unit": strings.Repeat("u", 128)}, "unit is too long (at most 127 characters)"},
		{400, jmap{"item_id": a.comb, "notes": strings.Repeat("n", 256)}, "notes is too long (at most 255 characters)"},
		// Rule 1: into a container, on this list.
		{400, jmap{"item_id": a.comb, "container_id": a.socks}, `"socks" is not a container`},
		{400, jmap{"item_id": a.comb, "container_id": a.kit}, `"kit" is not on this list`},
		{400, jmap{"item_id": a.comb, "container_id": 999}, "container_id: there is no item 999"},
		{400, jmap{"item_id": a.kit, "container_id": a.kit}, `"kit" cannot be put inside itself`},
		// Rule 2: a second copy of a container needs notes of its own.
		{409, jmap{"item_id": a.bag}, `"bag" is a container and is already on this list with no notes: give this one notes to tell the two apart`},
		{409, jmap{"item_id": a.car, "container_id": a.bag}, `"car" is a container and is already on this list with no notes`},
		// The same placement twice: the same item, container and notes (none).
		{409, jmap{"item_id": a.socks, "container_id": a.bag, "quantity": 9},
			`"socks" is already in "bag" on this list with no notes: change its quantity instead, or give this one notes`},
		{409, jmap{"item_id": a.socks, "container_id": a.bag, "notes": ""}, `"socks" is already in "bag" on this list with no notes`},
	}
	for _, c := range cases {
		a.fails(c.status, "POST", path, c.body, c.mention)
	}
	a.wantPlaces(trip, "car", "bag in car", "socks in bag")

	// Elsewhere the socks are welcome; at the top level only once.
	a.add(trip, a.socks, a.car, nil)
	a.add(trip, a.socks, 0, nil)
	a.fails(http.StatusConflict, "POST", path, jmap{"item_id": a.socks}, `"socks" is already at the top level of this list with no notes`)
	a.fails(http.StatusConflict, "POST", path, jmap{"item_id": a.socks, "container_id": nil}, `"socks" is already at the top level of this list with no notes`)
	a.wantPlaces(trip, "car", "bag in car", "socks in bag", "socks in car", "socks")
	a.wantPlaces(other, "kit")

	// In the same place again with other notes they are welcome too, but
	// once for each notes.
	a.add(trip, a.socks, a.bag, jmap{"notes": "wool"})
	a.add(trip, a.socks, a.bag, jmap{"notes": "cotton"})
	a.fails(http.StatusConflict, "POST", path, jmap{"item_id": a.socks, "container_id": a.bag, "notes": "wool"},
		`"socks" is already in "bag" on this list with the same notes: change its quantity instead, or give this one different notes`)
	a.wantPlaces(trip, "car", "bag in car", "socks in bag", "socks in car", "socks", "socks in bag", "socks in bag")
}

// A container can be on a list in several copies, told apart by their notes;
// an entry inside one names the copy's own row with parent_id.
func TestContentsAPIContainerCopies(t *testing.T) {
	a := newListAPI(t)
	trip := a.list("Trip")
	path := fmt.Sprintf("/api/lists/%v/contents", trip)
	car := a.add(trip, a.car, 0, nil)
	first := a.add(trip, a.bag, a.car, nil)
	socks := a.add(trip, a.socks, a.bag, nil) // by the item, while there is one bag

	a.fails(http.StatusConflict, "POST", path, jmap{"item_id": a.bag, "container_id": a.car},
		`"bag" is a container and is already on this list with no notes: give this one notes to tell the two apart`)
	second := a.add(trip, a.bag, 0, jmap{"notes": "spare"})
	a.fails(http.StatusConflict, "POST", path, jmap{"item_id": a.bag, "parent_id": car, "notes": "spare"},
		`"bag" is a container and is already on this list with the same notes: give this one different notes to tell the two apart`)

	// Now the item does not say which bag.
	const which = `"bag" is on this list more than once: say which one with parent_id (the entry's id)`
	a.fails(http.StatusBadRequest, "POST", path, jmap{"item_id": a.comb, "container_id": a.bag}, which)
	a.fails(http.StatusBadRequest, "PATCH", fmt.Sprintf("/api/contents/%v", socks), jmap{"container_id": a.bag, "quantity": 2}, which)
	got := a.obj(http.StatusCreated, "POST", path, jmap{"item_id": a.socks, "parent_id": second, "compartment_id": a.lid, "quantity": 4})
	want := jmap{"id": got["id"], "list_id": trip, "parent_id": second, "container_id": a.bag, "compartment_id": a.lid, "item_id": a.socks,
		"quantity": 4.0, "unit": nil, "status_id": stored, "notes": nil}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("POST into the second bag:\n got  %v\n want %v", got, want)
	}
	comb := a.add(trip, a.comb, 0, jmap{"parent_id": first, "container_id": a.bag}) // both, agreeing
	for _, c := range []struct {
		status  int
		method  string
		path    string
		body    jmap
		mention string
	}{
		{400, "POST", path, jmap{"item_id": a.towel, "parent_id": first, "container_id": a.car}, "parent_id and container_id name different containers: send one of them"},
		{400, "POST", path, jmap{"item_id": a.towel, "parent_id": 999}, "parent_id: there is no entry 999 on this list"},
		{400, "POST", path, jmap{"item_id": a.towel, "parent_id": "first"}, "parent_id must be a whole number"},
		{400, "POST", path, jmap{"item_id": a.towel, "parent_id": socks}, `"socks" is not a container`},
		{400, "POST", path, jmap{"item_id": a.bag, "parent_id": second, "notes": "inner"}, `"bag" cannot be put inside itself`},
		{409, "POST", path, jmap{"item_id": a.socks, "parent_id": second}, `"socks" is already in "bag" (spare) on this list with no notes`},
		{409, "PATCH", fmt.Sprintf("/api/contents/%v", socks), jmap{"parent_id": second}, `"socks" is already in "bag" (spare) on this list with no notes`},
		{409, "PATCH", fmt.Sprintf("/api/contents/%v", second), jmap{"notes": nil}, `"bag" is a container and is already on this list with no notes`},
		{400, "PATCH", fmt.Sprintf("/api/contents/%v", first), jmap{"parent_id": second}, `"bag" cannot be put inside itself`},
	} {
		a.fails(c.status, c.method, c.path, c.body, c.mention)
	}

	// A move from one copy to the other, and to the top level with null.
	moved := a.obj(http.StatusOK, "PATCH", fmt.Sprintf("/api/contents/%v", comb), jmap{"parent_id": second, "compartment_id": a.pocket})
	if moved["parent_id"] != second || moved["container_id"] != a.bag || moved["compartment_id"] != a.pocket {
		t.Fatalf("comb into the second bag's pocket: %v", moved)
	}
	moved = a.obj(http.StatusOK, "PATCH", fmt.Sprintf("/api/contents/%v", comb), jmap{"parent_id": nil})
	if moved["parent_id"] != nil || moved["container_id"] != nil || moved["compartment_id"] != nil {
		t.Fatalf("comb to the top level: %v", moved)
	}
	a.wantPlaces(trip, "car", "bag in car", "socks in bag", "bag", "socks in bag/lid", "comb")

	// Removing one copy takes its own contents and leaves the other's.
	a.gone("DELETE", fmt.Sprintf("/api/contents/%v", second))
	a.wantPlaces(trip, "car", "bag in car", "socks in bag", "comb")
	// With one bag left the item says which again.
	a.add(trip, a.towel, a.bag, nil)
	a.wantPlaces(trip, "car", "bag in car", "socks in bag", "comb", "towel in bag")
}

func TestContentsAPIPatch(t *testing.T) {
	a := newListAPI(t)
	trip := a.list("Trip")
	a.add(trip, a.car, 0, nil)
	bag := a.add(trip, a.bag, a.car, nil)
	socks := a.add(trip, a.socks, a.bag, jmap{"quantity": 2, "unit": "pairs", "status_id": packed, "notes": "wool"})
	kit := a.add(trip, a.kit, a.bag, nil)
	a.add(trip, a.socks, a.car, nil)
	path := fmt.Sprintf("/api/contents/%v", socks)
	patch := func(what string, body jmap, want jmap) {
		t.Helper()
		if got := a.obj(http.StatusOK, "PATCH", path, body); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s:\n got  %v\n want %v", what, got, want)
		}
	}

	// Partial: a key that is absent is left alone.
	want := jmap{"id": socks, "list_id": trip, "parent_id": bag, "container_id": a.bag, "compartment_id": nil, "item_id": a.socks, "quantity": 2.0, "unit": "pairs", "status_id": packed, "notes": "wool"}
	patch("nothing", jmap{}, want)
	want["quantity"] = 7.0
	patch("quantity", jmap{"quantity": 7}, want)
	want["status_id"] = missing
	patch("status", jmap{"status_id": missing}, want)
	want["notes"] = "thick"
	patch("notes", jmap{"notes": " thick "}, want)
	want["unit"] = "kg"
	patch("unit", jmap{"unit": "kg"}, want)

	// An explicit null clears unit and notes (as does an empty string)...
	want["unit"] = nil
	patch("unit to null", jmap{"unit": nil}, want)
	want["notes"] = nil
	patch("notes to null", jmap{"notes": nil}, want)
	want["unit"], want["notes"] = "g", "n"
	patch("set again", jmap{"unit": "g", "notes": "n"}, want)
	want["unit"], want["notes"] = nil, nil
	patch("to empty strings", jmap{"unit": "", "notes": ""}, want)

	// ...and for container_id means the top level; a number moves the row there.
	want["parent_id"], want["container_id"] = nil, nil
	patch("to the top level", jmap{"container_id": nil}, want)
	a.wantPlaces(trip, "car", "bag in car", "socks", "kit in bag", "socks in car")
	want["parent_id"], want["container_id"] = kit, a.kit
	patch("into the kit", jmap{"container_id": a.kit}, want)
	a.wantPlaces(trip, "car", "bag in car", "socks in kit", "kit in bag", "socks in car")
	// A container takes its contents along.
	moved := a.obj(http.StatusOK, "PATCH", fmt.Sprintf("/api/contents/%v", kit), jmap{"container_id": nil})
	if moved["container_id"] != nil || moved["id"] != kit {
		t.Fatalf("kit to the top level: %v", moved)
	}
	a.wantPlaces(trip, "car", "bag in car", "socks in kit", "kit", "socks in car")

	cases := []struct {
		status  int
		path    string
		body    jmap
		mention string
	}{
		{400, path, jmap{"quantity": 0}, "quantity must be a whole number from 1 up"},
		{400, path, jmap{"quantity": nil}, "quantity must be a whole number from 1 up"},
		{400, path, jmap{"status_id": nil}, "status_id is required"},
		{400, path, jmap{"status_id": 99}, "status_id: there is no status 99"},
		{400, path, jmap{"unit": strings.Repeat("u", 128)}, "unit is too long"},
		{400, path, jmap{"notes": strings.Repeat("n", 256)}, "notes is too long"},
		{400, path, jmap{"item_id": a.comb}, `unknown field "item_id" for a list entry`},
		// Rule 1.
		{400, path, jmap{"container_id": a.towel}, `"towel" is not a container`},
		{400, path, jmap{"container_id": 999}, "container_id: there is no item 999"},
		// Rule 3: not into itself or what is inside it.
		{400, fmt.Sprintf("/api/contents/%v", bag), jmap{"container_id": a.bag}, `"bag" cannot be put inside itself`},
		{400, "/api/contents/1", jmap{"container_id": a.bag}, `"car" cannot be moved into "bag", which is inside it`},
		// A placement that is taken: the same item and notes (none) in the car.
		{409, path, jmap{"container_id": a.car}, `"socks" is already in "car" on this list with no notes: change its quantity instead, or give this one notes`},
		// One bad field refuses the whole change.
		{400, path, jmap{"container_id": a.bag, "quantity": 3, "status_id": 99}, "there is no status 99"},
	}
	for _, c := range cases {
		a.fails(c.status, "PATCH", c.path, c.body, c.mention)
	}
	a.wantPlaces(trip, "car", "bag in car", "socks in kit", "kit", "socks in car")
	patch("after the refused requests", jmap{}, want)

	// Notes tell the entries of an item in one place apart: editing them
	// into another entry's is refused, and a move is checked with the notes
	// it brings.
	spare := a.add(trip, a.socks, a.kit, jmap{"notes": "spare"})
	a.fails(http.StatusConflict, "PATCH", path, jmap{"notes": "spare"},
		`"socks" is already in "kit" on this list with the same notes: change its quantity instead, or give this one different notes`)
	a.fails(http.StatusConflict, "PATCH", fmt.Sprintf("/api/contents/%v", spare), jmap{"notes": ""},
		`"socks" is already in "kit" on this list with no notes: change its quantity instead, or give this one notes`)
	a.fails(http.StatusConflict, "PATCH", fmt.Sprintf("/api/contents/%v", spare), jmap{"container_id": a.car, "notes": nil},
		`"socks" is already in "car" on this list with no notes`)
	patch("after the refused notes", jmap{}, want)
	want["parent_id"], want["container_id"], want["notes"] = 1.0, a.car, "wool" // the car's row is the first
	patch("into the car as wool socks", jmap{"container_id": a.car, "notes": "wool"}, want)
	a.wantPlaces(trip, "car", "bag in car", "socks in car", "kit", "socks in car", "socks in kit")
}

func TestContentsAPIDelete(t *testing.T) {
	a := newListAPI(t)
	build := func(name string) (list float64, bag float64) {
		t.Helper()
		list = a.list(name)
		a.add(list, a.car, 0, nil)
		bag = a.add(list, a.bag, a.car, nil)
		a.add(list, a.kit, a.bag, nil)
		a.add(list, a.comb, a.kit, nil)
		a.add(list, a.socks, a.bag, nil)
		a.add(list, a.towel, a.car, nil)
		return list, bag
	}
	all := []string{"car", "bag in car", "kit in bag", "comb in kit", "socks in bag", "towel in car"}

	// Without the parameter, and with contents=remove, what is inside goes too.
	for _, query := range []string{"", "?contents=remove", "?contents="} {
		list, bag := build("Remove " + query)
		a.gone("DELETE", fmt.Sprintf("/api/contents/%v%s", bag, query))
		a.wantPlaces(list, "car", "towel in car")
		a.fails(http.StatusNotFound, "DELETE", fmt.Sprintf("/api/contents/%v%s", bag, query), nil, "not found")
	}

	// contents=keep moves what was directly inside to where the container was.
	list, bag := build("Keep")
	a.gone("DELETE", fmt.Sprintf("/api/contents/%v?contents=keep", bag))
	a.wantPlaces(list, "car", "kit in car", "comb in kit", "socks in car", "towel in car")
	a.fails(http.StatusNotFound, "DELETE", fmt.Sprintf("/api/contents/%v?contents=keep", bag), nil, "not found")

	// Any other value is refused, and nothing is deleted.
	list, bag = build("Invalid")
	for _, query := range []string{"?contents=bogus", "?contents=KEEP", "?contents=true", "?contents=1", "?contents=move", "?contents=keep%20"} {
		a.fails(http.StatusBadRequest, "DELETE", fmt.Sprintf("/api/contents/%v%s", bag, query), nil, `contents must be "remove" or "keep"`)
	}
	a.wantPlaces(list, all...)
	// Other parameters are ignored.
	a.gone("DELETE", fmt.Sprintf("/api/contents/%v?keep=1&other=x", bag))
	a.wantPlaces(list, "car", "towel in car")

	// Keeping is refused when something inside is already at the destination.
	list, bag = build("Clash")
	a.add(list, a.socks, a.car, nil)
	a.fails(http.StatusConflict, "DELETE", fmt.Sprintf("/api/contents/%v?contents=keep", bag), nil,
		`the contents cannot be kept: "socks" is already in the place they would move to, and neither has notes: give one of them notes first`)
	a.wantPlaces(list, append(all[:len(all):len(all)], "socks in car")...)
	a.gone("DELETE", fmt.Sprintf("/api/contents/%v", bag))
	a.wantPlaces(list, "car", "towel in car", "socks in car")
}
