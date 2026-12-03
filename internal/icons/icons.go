// Package icons is the set of icons a category can carry: Material Design
// Icons (Pictogrammers' community set, which takes in Google's Material
// Design icons), version 7.4.47, Apache License 2.0 (LICENSE, beside this
// file). The set is built into the binary (mdi.txt.gz, made from the @mdi/svg
// package by scripts/mdi-import.py), so nothing is fetched from anywhere when
// it is used.
//
// An icon is named as in the set ("bag-personal") and drawn by one SVG path
// on a 24x24 view box. The set is read the first time it is needed.
package icons

import (
	"bufio"
	"bytes"
	"compress/gzip"
	_ "embed"
	"regexp"
	"sort"
	"strings"
	"sync"
)

//go:embed mdi.txt.gz
var data []byte

// Version is the version of Material Design Icons built in.
const Version = "7.4.47"

// Icon is one icon of the set.
type Icon struct {
	Name string `json:"name"`
	Path string `json:"path"` // the d attribute of its path, on a 24x24 view box
}

type entry struct {
	Icon
	words string // its aliases and tags, lower case, space separated
}

var (
	once   sync.Once
	all    []entry
	byName map[string]int
)

func load() {
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		panic("icons: " + err.Error())
	}
	byName = map[string]int{}
	sc := bufio.NewScanner(zr)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if line == "" || line[0] == '#' {
			continue
		}
		f := strings.SplitN(line, "\t", 3)
		if len(f) < 2 {
			continue
		}
		e := entry{Icon: Icon{Name: f[0], Path: f[1]}}
		if len(f) == 3 {
			e.words = f[2]
		}
		byName[e.Name] = len(all)
		all = append(all, e)
	}
	if err := sc.Err(); err != nil {
		panic("icons: " + err.Error())
	}
}

// NameRe is what an icon's name looks like (the database holds to it too:
// CK_Item_Categories_Icon).
var NameRe = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// Count is how many icons there are.
func Count() int { once.Do(load); return len(all) }

// Has reports whether the set has an icon of that name.
func Has(name string) bool {
	once.Do(load)
	_, ok := byName[name]
	return ok
}

// Path is the drawing of the named icon ("" if there is none).
func Path(name string) string {
	once.Do(load)
	if i, ok := byName[name]; ok {
		return all[i].Path
	}
	return ""
}

// Suggested are shown before anything is searched for: things that get packed.
var Suggested = []string{
	"bag-personal", "bag-suitcase", "briefcase", "bag-carry-on", "car", "bicycle", "airplane",
	"tshirt-crew", "hanger", "shoe-sneaker", "hat-fedora", "sunglasses", "umbrella", "weather-sunny", "snowflake",
	"toothbrush", "lotion", "medical-bag", "pill", "food-apple", "coffee", "silverware-fork-knife", "cup-water",
	"laptop", "cellphone", "battery-charging", "power-plug", "headphones", "camera", "book-open-variant", "passport",
	"file-document", "wallet", "key", "tent", "campfire", "fish", "tools", "flashlight",
	"basketball", "teddy-bear", "paw", "baby-carriage", "home", "package-variant", "star", "heart",
}

// Search finds icons by their names, aliases and tags: every word of q must
// be found in one of those. The best matches come first (a name that is the
// word, then names that start with it, then names with a part that does,
// then the other words), at most limit of them. An empty q gives Suggested.
func Search(q string, limit int) []Icon {
	once.Do(load)
	out := []Icon{}
	words := strings.Fields(strings.ToLower(q))
	if len(words) == 0 {
		for _, n := range Suggested {
			if i, ok := byName[n]; ok && len(out) < limit {
				out = append(out, all[i].Icon)
			}
		}
		return out
	}
	type hit struct {
		i     int
		score int
	}
	var hits []hit
	for i, e := range all {
		total := 0
		for _, w := range words {
			s := score(e, w)
			if s < 0 {
				total = -1
				break
			}
			total += s
		}
		if total >= 0 {
			hits = append(hits, hit{i, total})
		}
	}
	sort.SliceStable(hits, func(a, b int) bool {
		ea, eb := all[hits[a].i], all[hits[b].i]
		if hits[a].score != hits[b].score {
			return hits[a].score < hits[b].score
		}
		if len(ea.Name) != len(eb.Name) {
			return len(ea.Name) < len(eb.Name)
		}
		return ea.Name < eb.Name
	})
	for _, h := range hits {
		if len(out) == limit {
			break
		}
		out = append(out, all[h.i].Icon)
	}
	return out
}

// score is how well one word of a search matches an icon (lower is better), or -1.
func score(e entry, w string) int {
	switch {
	case e.Name == w:
		return 0
	case strings.HasPrefix(e.Name, w):
		return 1
	case strings.Contains("-"+e.Name, "-"+w):
		return 2
	case strings.Contains(e.Name, w):
		return 3
	case strings.HasPrefix(e.words, w) || strings.Contains(e.words, " "+w) || strings.Contains(e.words, "-"+w) || strings.Contains(e.words, "/"+w):
		return 4
	case strings.Contains(e.words, w):
		return 5
	}
	return -1
}
