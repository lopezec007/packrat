package icons

import "testing"

func TestTheSetIsBuiltIn(t *testing.T) {
	if n := Count(); n < 7000 {
		t.Fatalf("Count() = %d, want the whole set", n)
	}
	for _, name := range Suggested {
		if !Has(name) {
			t.Errorf("suggested icon %q is not in the set", name)
		}
	}
	if !Has("bag-personal") || Has("no-such-icon") || Has("") {
		t.Error("Has is wrong")
	}
	if p := Path("bag-personal"); len(p) < 10 || p[0] != 'M' {
		t.Errorf("Path(bag-personal) = %q", p)
	}
	for _, name := range []string{"bag-personal", "a", "tshirt-crew", "numeric-1-box"} {
		if !NameRe.MatchString(name) {
			t.Errorf("NameRe refuses %q", name)
		}
	}
	for _, name := range []string{"", "Bag", "bag_personal", "-bag", "bag-", "bag--x", "bag personal"} {
		if NameRe.MatchString(name) {
			t.Errorf("NameRe takes %q", name)
		}
	}
}

func TestSearch(t *testing.T) {
	if got := Search("", 5); len(got) != 5 || got[0].Name != Suggested[0] {
		t.Errorf("Search(\"\") = %v", got)
	}
	got := Search("tooth", 10)
	if len(got) == 0 || got[0].Name != "tooth" {
		t.Errorf("Search(tooth) starts %v", got)
	}
	// Every word must match; a tag finds an icon whose name does not say it.
	for _, ic := range Search("bag personal", 50) {
		if ic.Name == "bag-suitcase" {
			t.Errorf("bag-suitcase matches \"bag personal\"")
		}
	}
	if len(Search("zzzzqqq", 10)) != 0 {
		t.Error("a word in no icon still matches")
	}
	if n := len(Search("a", 30)); n != 30 {
		t.Errorf("the limit: %d", n)
	}
}
