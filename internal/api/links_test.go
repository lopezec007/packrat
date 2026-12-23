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
	want := `{"id":2,"name":"Trip","list_category_id":null,"list_status_id":null,"root_id":null,"comments":null,"rows":2,"status_counts":{"1":1,"2":1},"links":[1],"linked_by":0,` +
		`"contents":[{"id":2,"list_id":2,"parent_id":null,"container_id":null,"compartment_id":null,"item_id":` + fmt.Sprint(a.socks) + `,"quantity":1,"unit":null,"status_id":2,"notes":null}],` +
		`"linked":[{"list_id":1,"name":"Toiletries","direct":true,"via":2,"parent_id":null,"compartment_id":null,"root_id":null,"contents":[` + entry + `]}]}`
	if status != http.StatusOK || raw != want {
		t.Fatalf("POST links:\n got  %d %s\n want %s", status, raw, want)
	}
	if status, _, raw := a.call("GET", "/api/lists/2", nil); status != http.StatusOK || raw != want {
		t.Fatalf("GET the linking list:\n got  %d %s\n want %s", status, raw, want)
	}
	// The listing has the links and counts, without the contents.
	wantAll := []any{
		jmap{"id": toiletries, "name": "Toiletries", "list_category_id": nil, "list_status_id": nil, "root_id": nil, "comments": nil, "rows": 1.0, "status_counts": jmap{"1": 1.0}, "links": []any{}, "linked_by": 1.0, "pinned": false},
		jmap{"id": trip, "name": "Trip", "list_category_id": nil, "list_status_id": nil, "root_id": nil, "comments": nil, "rows": 2.0, "status_counts": jmap{"1": 1.0, "2": 1.0}, "links": []any{toiletries}, "linked_by": 0.0, "pinned": false},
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

// A link has a place on the linking list: given when linking, moved by
// PATCH, shown on every linked list (via, parent_id, compartment_id) with
// the linked list's own container (root_id).
func TestLinkPlacesAPI(t *testing.T) {
	a := newListAPI(t)
	kit, trip, more := a.list("Kit"), a.list("Trip"), a.list("More") // 1, 2, 3
	towel := a.add(kit, a.towel, 0, nil)                             // 1
	bag := a.add(trip, a.bag, 0, nil)                                // 2
	comb := a.add(trip, a.comb, a.bag, nil)                          // 3
	car := a.add(kit, a.car, 0, nil)                                 // 4
	a.add(more, a.socks, 0, nil)                                     // 5
	inner := a.add(kit, a.kit, a.car, nil)                           // 6: a kit in the kit list's car
	links := fmt.Sprintf("/api/lists/%v/links", trip)

	d := a.obj(http.StatusOK, "POST", links, jmap{"sources": []float64{kit}, "parent_id": bag, "compartment_id": a.lid})
	if l := d["linked"].([]any)[0].(jmap); l["via"] != trip || l["parent_id"] != bag || l["compartment_id"] != a.lid || l["root_id"] != nil {
		t.Fatalf("POST links with a place: %v", l)
	}
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", kit), jmap{"sources": []float64{more}, "parent_id": car, "compartment_id": a.boot})
	status, _, raw := a.call("GET", fmt.Sprintf("/api/lists/%v", trip), nil)
	for _, want := range []string{
		`"linked":[{"list_id":1,"name":"Kit","direct":true,"via":2,"parent_id":2,"compartment_id":1,"root_id":null,"contents":[{"id":1,`,
		`{"list_id":3,"name":"More","direct":false,"via":1,"parent_id":4,"compartment_id":3,"root_id":null,"contents":[{"id":5,`,
	} {
		if status != http.StatusOK || !strings.Contains(raw, want) {
			t.Fatalf("GET the trip:\n got  %d %s\n want it to contain %s", status, raw, want)
		}
	}

	// PATCH moves a link and returns the list.
	move := links + fmt.Sprintf("/%v", kit)
	place := func(d jmap) []any {
		l := d["linked"].([]any)[0].(jmap)
		return []any{l["parent_id"], l["compartment_id"]}
	}
	for _, c := range []struct {
		body jmap
		want []any
	}{
		{jmap{"compartment_id": a.pocket}, []any{bag, a.pocket}},
		{jmap{"parent_id": bag}, []any{bag, a.pocket}},
		{jmap{"compartment_id": nil}, []any{bag, nil}},
		{jmap{"parent_id": nil}, []any{nil, nil}},
		{jmap{"parent_id": bag, "compartment_id": a.lid}, []any{bag, a.lid}},
		{jmap{}, []any{bag, a.lid}},
	} {
		d := a.obj(http.StatusOK, "PATCH", move, c.body)
		if got := place(d); !reflect.DeepEqual(got, c.want) || d["id"] != trip || len(d["contents"].([]any)) != 2 {
			t.Fatalf("PATCH %v: %v, want %v", c.body, got, c.want)
		}
	}
	for _, c := range []struct {
		body    any
		mention string
	}{
		{jmap{"parent_id": comb}, `parent_id: "comb" is not a container`},
		{jmap{"parent_id": towel}, "parent_id: there is no entry 1 on this list"},
		{jmap{"parent_id": 40000000000}, "parent_id: there is no entry 40000000000 on this list"},
		{jmap{"compartment_id": a.boot}, `that compartment is not one of "bag"'s`},
		{jmap{"compartment_id": 999}, "compartment_id: there is no compartment 999"},
		{jmap{"parent_id": nil, "compartment_id": a.lid}, "a linked list at the top level of a list is in no container, so it cannot be in a compartment"},
		{jmap{"parent_id": "2"}, "parent_id must be a whole number"},
		{jmap{"source_list_id": kit}, `unknown field "source_list_id" for a link`},
		{[]any{}, "invalid JSON body"},
	} {
		a.fails(http.StatusBadRequest, "PATCH", move, c.body, c.mention)
	}
	a.fails(http.StatusNotFound, "PATCH", fmt.Sprintf("%s/%v", links, more), jmap{"parent_id": nil}, "not found") // through another
	a.fails(http.StatusNotFound, "PATCH", links+"/999", jmap{"parent_id": nil}, "not found")
	a.fails(http.StatusNotFound, "PATCH", links+"/abc", jmap{"parent_id": nil}, "not found")
	a.fails(http.StatusNotFound, "PATCH", fmt.Sprintf("/api/lists/999/links/%v", kit), jmap{"parent_id": nil}, "not found")
	// POST refuses a place that is not one, and links nothing.
	other := a.list("Other")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{other}, "parent_id": comb}, `parent_id: "comb" is not a container`)
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{other}, "compartment_id": a.lid}, "a linked list at the top level of a list is in no container")
	a.fails(http.StatusBadRequest, "POST", links, jmap{"sources": []float64{other}, "place": nil}, "invalid JSON body")
	d = a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil)
	if !reflect.DeepEqual(d["links"], []any{kit}) || !reflect.DeepEqual(place(d), []any{bag, a.lid}) {
		t.Fatalf("after the refused requests: %v", d)
	}

	// The kit list's container, and the trip sees it.
	path := fmt.Sprintf("/api/lists/%v", kit)
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"root_id": car}); d["root_id"] != car {
		t.Fatalf("PATCH root_id: %v", d)
	}
	if l := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil)["linked"].([]any)[0].(jmap); l["root_id"] != car {
		t.Fatalf("the kit's container on the trip: %v", l)
	}
	for _, l := range a.arr(http.StatusOK, "GET", "/api/lists", nil) {
		if l := l.(jmap); l["id"] == kit && l["root_id"] != car || l["id"] != kit && l["root_id"] != nil {
			t.Fatalf("GET /api/lists: %v", l)
		}
	}
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"root_id": towel}, `root_id: "towel" is not a container`)
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"root_id": bag}, "root_id: there is no entry 2 on this list")
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"root_id": inner}, `root_id: "kit" is inside another container: only a container at the top level can be the list's container`)
	a.fails(http.StatusBadRequest, "PATCH", path, jmap{"root_id": "4"}, "root_id must be a whole number")
	if d := a.obj(http.StatusOK, "GET", path, nil); d["root_id"] != car {
		t.Fatalf("after the refused PATCHes: %v", d)
	}
	if d := a.obj(http.StatusOK, "PATCH", path, jmap{"root_id": nil}); d["root_id"] != nil {
		t.Fatalf("PATCH root_id null: %v", d)
	}

	// Removing the bag, keeping what is in it: the link goes where the comb goes.
	a.gone("DELETE", fmt.Sprintf("/api/contents/%v?contents=keep", bag))
	if got := place(a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", trip), nil)); !reflect.DeepEqual(got, []any{nil, nil}) {
		t.Fatalf("the link after its container went: %v", got)
	}
}

// POST .../links/{source}/copy turns a link into a copy, answering as an
// import does.
func TestConvertLinkAPI(t *testing.T) {
	a := newListAPI(t)
	kit, trip, more := a.list("Kit"), a.list("Trip"), a.list("More")
	towel := a.add(kit, a.towel, 0, jmap{"notes": "big"})
	car := a.add(kit, a.car, 0, nil)
	a.add(kit, a.socks, a.car, jmap{"compartment_id": a.boot})
	bag := a.add(trip, a.bag, 0, nil)
	a.add(more, a.comb, 0, nil)
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", kit), jmap{"sources": []float64{more}, "parent_id": car})
	a.obj(http.StatusOK, "POST", fmt.Sprintf("/api/lists/%v/links", trip), jmap{"sources": []float64{kit}, "parent_id": bag, "compartment_id": a.pocket})
	a.obj(http.StatusOK, "PATCH", fmt.Sprintf("/api/lists/%v/linked/%v", trip, towel), jmap{"status_id": packed, "notes": "the blue one"})
	before := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", kit), nil)

	url := fmt.Sprintf("/api/lists/%v/links/%v/copy", trip, kit)
	got := a.obj(http.StatusOK, "POST", url, nil)
	if !reflect.DeepEqual(jsonKeys(got), []string{"added", "linked", "list", "raised"}) || got["added"] != 3.0 || got["raised"] != 0.0 || got["linked"] != 1.0 {
		t.Fatalf("POST copy: %v", got)
	}
	d := got["list"].(jmap)
	if !reflect.DeepEqual(d["links"], []any{more}) {
		t.Fatalf("the trip's links: %v", d["links"])
	}
	if got, want := a.places(trip), []string{"bag", "towel in bag/pocket", "car in bag/pocket", "socks in car/boot"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("the trip: %v, want %v", got, want)
	}
	rows := d["contents"].([]any)
	if r := rows[1].(jmap); r["status_id"] != packed || r["notes"] != "the blue one" {
		t.Fatalf("the towel on the trip: %v", r)
	}
	if l := d["linked"].([]any)[0].(jmap); l["list_id"] != more || l["direct"] != true || l["via"] != trip || l["parent_id"] != rows[2].(jmap)["id"] || l["compartment_id"] != nil {
		t.Fatalf("the more list on the trip: %v", l)
	}
	// The kit is as it was, but that the trip no longer links it.
	before["linked_by"] = 0.0
	if after := a.obj(http.StatusOK, "GET", fmt.Sprintf("/api/lists/%v", kit), nil); !reflect.DeepEqual(after, before) {
		t.Fatalf("the kit changed:\n got  %v\n want %v", after, before)
	}

	a.fails(http.StatusNotFound, "POST", url, nil, "not found")
	a.fails(http.StatusNotFound, "POST", fmt.Sprintf("/api/lists/%v/links/%v/copy", more, kit), nil, "not found")
	a.fails(http.StatusNotFound, "POST", fmt.Sprintf("/api/lists/999/links/%v/copy", kit), nil, "not found")
	a.fails(http.StatusNotFound, "POST", fmt.Sprintf("/api/lists/%v/links/abc/copy", trip), nil, "not found")
}
