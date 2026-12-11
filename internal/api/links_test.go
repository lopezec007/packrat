package api_test

import (
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// linkedNames lists what a list detail shows of the lists it links, as
// "name" or "name (through another)".
func linkedNames(d jmap) []string {
	out := []string{}
	for _, l := range d["linked"].([]any) {
		s := l.(jmap)["name"].(string)
		if l.(jmap)["direct"] != true {
			s += " (through another)"
		}
		out = append(out, s)
	}
	return out
}

// Every linking route answers with the documented shape: the list detail
// with its links and what it shows of them, or the one linked entry.
func TestLinksAPIShapes(t *testing.T) {
	a := newListAPI(t)
	toiletries := a.list("Toiletries") // 1
	trip := a.list("Trip")             // 2
	comb := a.add(toiletries, a.comb, 0, jmap{"notes": "travel size"})
	a.add(trip, a.socks, 0, jmap{"status_id": packed})

	status, _, raw := a.call("POST", "/api/lists/2/links", jmap{"sources": []float64{toiletries}})
	entry := fmt.Sprintf(`{"id":1,"list_id":1,"parent_id":null,"container_id":null,"compartment_id":null,"item_id":%v,"quantity":1,"unit":null,"status_id":1,"notes":"travel size","source_notes":"travel size"}`, a.comb)
	want := `{"id":2,"name":"Trip","list_category_id":null,"list_status_id":null,"comments":null,"rows":2,"status_counts":{"1":1,"2":1},"links":[1],"linked_by":0,` +
		`"contents":[{"id":2,"list_id":2,"parent_id":null,"container_id":null,"compartment_id":null,"item_id":` + fmt.Sprint(a.socks) + `,"quantity":1,"unit":null,"status_id":2,"notes":null}],` +
		`"linked":[{"list_id":1,"name":"Toiletries","direct":true,"contents":[` + entry + `]}]}`
	if status != http.StatusOK || raw != want {
		t.Fatalf("POST links:\n got  %d %s\n want %s", status, raw, want)
	}
	if status, _, raw := a.call("GET", "/api/lists/2", nil); status != http.StatusOK || raw != want {
		t.Fatalf("GET the linking list:\n got  %d %s\n want %s", status, raw, want)
	}
	// The listing has the links and counts, without the contents.
	wantAll := []any{
		jmap{"id": toiletries, "name": "Toiletries", "list_category_id": nil, "list_status_id": nil, "comments": nil, "rows": 1.0, "status_counts": jmap{"1": 1.0}, "links": []any{}, "linked_by": 1.0},
		jmap{"id": trip, "name": "Trip", "list_category_id": nil, "list_status_id": nil, "comments": nil, "rows": 2.0, "status_counts": jmap{"1": 1.0, "2": 1.0}, "links": []any{toiletries}, "linked_by": 0.0},
	}
	if got := a.arr(http.StatusOK, "GET", "/api/lists", nil); !reflect.DeepEqual(got, wantAll) {
		t.Fatalf("GET /api/lists:\n got  %v\n want %v", got, wantAll)
	}

	// PATCH of a linked entry returns the entry as the list shows it.
	status, _, raw = a.call("PATCH", fmt.Sprintf("/api/lists/2/linked/%v", comb), jmap{"status_id": missing, "notes": " the blue one "})
	entry = strings.Replace(strings.Replace(entry, `"status_id":1`, `"status_id":3`, 1), `"notes":"travel size"`, `"notes":"the blue one"`, 1)
	if status != http.StatusOK || raw != entry {
		t.Fatalf("PATCH a linked entry:\n got  %d %s\n want %s", status, raw, entry)
	}
	d := a.obj(http.StatusOK, "GET", "/api/lists/2", nil)
	if !reflect.DeepEqual(d["status_counts"], jmap{"2": 1.0, "3": 1.0}) {
		t.Fatalf("the counts after the PATCH: %v", d)
	}
	// The source is as it was.
	src := a.obj(http.StatusOK, "GET", "/api/lists/1", nil)
	if row := src["contents"].([]any)[0].(jmap); row["status_id"] != stored || row["notes"] != "travel size" || src["linked_by"] != 1.0 {
		t.Fatalf("the source after the PATCH: %v", src)
	}

	// DELETE of a link returns the list, linking nothing.
	d = a.obj(http.StatusOK, "DELETE", "/api/lists/2/links/1", nil)
	if !reflect.DeepEqual(d["links"], []any{}) || !reflect.DeepEqual(d["linked"], []any{}) || d["rows"] != 1.0 {
		t.Fatalf("DELETE the link: %v", d)
	}
	a.fails(http.StatusNotFound, "DELETE", "/api/lists/2/links/1", nil, "not found")
	// Linked again, the entry starts afresh: what the list said went with the link.
	d = a.obj(http.StatusOK, "POST", "/api/lists/2/links", jmap{"sources": []float64{toiletries}})
	if row := d["linked"].([]any)[0].(jmap)["contents"].([]any)[0].(jmap); row["status_id"] != stored || row["notes"] != "travel size" {
		t.Fatalf("linked again: %v", row)
	}
}

func TestLinksAPIRefused(t *testing.T) {
	a := newListAPI(t)
	kit, trip, other := a.list("Kit"), a.list("Trip"), a.list("Other")
	comb := a.add(kit, a.comb, 0, nil)
	own := a.add(trip, a.socks, 0, nil)
	lamp := a.add(other, a.towel, 0, nil)
	links := fmt.Sprintf("/api/lists/%v/links", trip)
	a.obj(http.StatusOK, "POST", links, jmap{"sources": []float64{kit, kit}})

	a.fails(http.StatusBadRequest, "POST", links, jmap{}, "sources: name at least one list to link")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{}}, "sources: name at least one list to link")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{other, trip}}, "sources: a list cannot link itself")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{other, 999}}, "sources: there is no list 999")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{40000}}, "sources: there is no list 40000")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []any{"Kit"}}, "invalid JSON body")
	a.fails(http.StatusNotFound, "POST", "/api/lists/999/links", jmap{"sources": []float64{kit}}, "not found")

	a.fails(http.StatusNotFound, "DELETE", fmt.Sprintf("%s/%v", links, other), nil, "not found")
	a.fails(http.StatusNotFound, "DELETE", fmt.Sprintf("/api/lists/%v/links/%v", kit, trip), nil, "not found")
	a.fails(http.StatusNotFound, "DELETE", fmt.Sprintf("/api/lists/999/links/%v", kit), nil, "not found")
	a.fails(http.StatusNotFound, "DELETE", links+"/abc", nil, "not found")

	linked := func(content float64) string { return fmt.Sprintf("/api/lists/%v/linked/%v", trip, content) }
	a.fails(http.StatusBadRequest, "PATCH", linked(comb), jmap{"quantity": 2}, `unknown field "quantity" for a linked entry`)
	a.fails(http.StatusBadRequest, "PATCH", linked(comb), jmap{"notes": strings.Repeat("n", 256)}, "notes is too long (at most 255 characters)")
	a.fails(http.StatusBadRequest, "PATCH", linked(comb), jmap{"status_id": 99}, "status_id: there is no status 99")
	a.fails(http.StatusBadRequest, "PATCH", linked(comb), jmap{"status_id": nil}, "status_id is required")
	a.fails(http.StatusNotFound, "PATCH", linked(own), jmap{"status_id": packed}, "not found")
	a.fails(http.StatusNotFound, "PATCH", linked(lamp), jmap{"status_id": packed}, "not found")
	a.fails(http.StatusNotFound, "PATCH", linked(9999), jmap{"status_id": packed}, "not found")
	a.fails(http.StatusNotFound, "PATCH", fmt.Sprintf("/api/lists/999/linked/%v", comb), jmap{"status_id": packed}, "not found")
	// An own entry is changed as before, and a linked one is not an own entry.
	a.fails(http.StatusNotFound, "PATCH", fmt.Sprintf("/api/lists/%v/linked/%v", kit, comb), jmap{"status_id": packed}, "not found")

	d := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil)
	if !reflect.DeepEqual(d["links"], []any{kit}) || !reflect.DeepEqual(d["status_counts"], jmap{"1": 2.0}) {
		t.Fatalf("after the refused requests: %v", d)
	}
}

// Links are followed through other lists; giving every entry a status gives
// it to the linked ones too; deleting a list takes its links.
func TestLinksAPIFollowStatusesAndDelete(t *testing.T) {
	a := newListAPI(t)
	trip, kit, more := a.list("Trip"), a.list("Kit"), a.list("More")
	a.add(trip, a.socks, 0, nil)
	comb := a.add(kit, a.comb, 0, nil)
	a.add(more, a.towel, 0, nil)
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", trip), jmap{"sources": []float64{kit}})
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", kit), jmap{"sources": []float64{more, trip}})
	a.obj(http.StatusOK, "PATCH", fmt.Sprintf("/api/lists/%v/linked/%v", trip, comb), jmap{"notes": "blue"})

	d := a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/statuses", trip), jmap{"status_id": packed})
	if got := linkedNames(d); !reflect.DeepEqual(got, []string{"Kit", "More (through another)"}) {
		t.Fatalf("what the trip shows: %v", got)
	}
	if d["rows"] != 3.0 || !reflect.DeepEqual(d["status_counts"], jmap{"2": 3.0}) {
		t.Fatalf("the trip after POST statuses: %v", d)
	}
	if row := d["linked"].([]any)[0].(jmap)["contents"].([]any)[0].(jmap); row["status_id"] != packed || row["notes"] != "blue" || row["source_notes"] != nil {
		t.Fatalf("the comb on the trip: %v", row)
	}
	k := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", kit), nil)
	if !reflect.DeepEqual(k["status_counts"], jmap{"1": 3.0}) || !reflect.DeepEqual(linkedNames(k), []string{"More", "Trip"}) || k["linked_by"] != 1.0 {
		t.Fatalf("the kit: %v", k)
	}

	// The status is in use on the trip's linked entries alone.
	bought := a.obj(http.StatusCreated, "POST", "/api/ref/statuses", jmap{"name": "Bought", "color": "#112233", "shortcut": "b"})["id"]
	a.obj(http.StatusOK, "PATCH", fmt.Sprintf("/api/lists/%v/linked/%v", trip, comb), jmap{"status_id": bought})
	for _, s := range a.arr(http.StatusOK, "GET", "/api/ref/statuses", nil) {
		if s.(jmap)["id"] == bought && s.(jmap)["use_count"] != 1.0 {
			t.Fatalf("use_count of a status on a linked entry: %v", s)
		}
	}
	a.fails(http.StatusConflict, "DELETE", fmt.Sprintf("/api/ref/statuses/%v", bought), nil,
		"this status is in use on a list, for entries it shows from a list it links: give those entries another status first")

	// Deleting the kit takes its links, both ways, and what the trip kept.
	a.gone("DELETE", fmt.Sprintf("/api/lists/%v", kit))
	d = a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil)
	if !reflect.DeepEqual(d["links"], []any{}) || !reflect.DeepEqual(d["linked"], []any{}) || d["linked_by"] != 0.0 || d["rows"] != 1.0 {
		t.Fatalf("the trip after the kit went: %v", d)
	}
	a.gone("DELETE", fmt.Sprintf("/api/ref/statuses/%v", bought))
}

// A list made from others, or one they are imported into, links what they
// link; the previews say how many lists that is.
func TestLinksAPICopies(t *testing.T) {
	a := newListAPI(t)
	toiletries, aid := a.list("Toiletries"), a.list("First Aid")
	a.add(toiletries, a.comb, 0, nil)
	camp := a.list("Camp")
	a.add(camp, a.bag, 0, nil)
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", camp), jmap{"sources": []float64{toiletries, aid}})

	if p := a.obj(http.StatusOK, "POST", "/api/lists/preview", jmap{"sources": []float64{camp}}); !reflect.DeepEqual(p, jmap{"rows": 1.0, "linked": 2.0}) {
		t.Fatalf("preview: %v", p)
	}
	d := a.obj(http.StatusCreated, "POST", "/api/lists", jmap{"name": "Copy", "sources": []float64{camp}})
	if !reflect.DeepEqual(d["links"], []any{toiletries, aid}) || d["rows"] != 2.0 || len(d["contents"].([]any)) != 1 {
		t.Fatalf("the copy: %v", d)
	}

	trip := a.list("Trip")
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", trip), jmap{"sources": []float64{aid}})
	url := fmt.Sprintf("/api/lists/%v/import", trip)
	if p := a.obj(http.StatusOK, "POST", url+"/preview", jmap{"sources": []float64{camp}}); !reflect.DeepEqual(p, jmap{"added": 1.0, "raised": 0.0, "linked": 1.0}) {
		t.Fatalf("preview of the import: %v", p)
	}
	got := a.obj(http.StatusOK, "POST", url, jmap{"sources": []float64{camp}})
	if got["linked"] != 1.0 || got["added"] != 1.0 || !reflect.DeepEqual(got["list"].(jmap)["links"], []any{toiletries, aid}) {
		t.Fatalf("import: %v", got)
	}
	if again := a.obj(http.StatusOK, "POST", url, jmap{"sources": []float64{camp}}); again["linked"] != 0.0 {
		t.Fatalf("import again: %v", again)
	}
}
