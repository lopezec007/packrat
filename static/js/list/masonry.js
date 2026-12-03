// Masonry for the boxes of a list (list/boxes.js): the cards of one parent
// (the containers and compartments inside a container, or the top level of
// the list) are laid out in columns, each card directly under the one before
// it in its column, so that the parent is as short as it can reasonably be
// and leaves little empty.
//
//   const m = masonry();
//   m.layout(root, {rebalance})   arrange every .pk-boxes under root (call after drawing)
//
// Tracks. A parent is as many tracks wide as fit cards of the width the
// stylesheet asks for (--card-min on .pk-boxes; the gap is its column-gap),
// at the top level; inside a card, as many tracks as the card spans. A
// column is one track wide, or, holding a single card much taller than its
// neighbours, several: that card then spans them and lays out what is in it
// in as many columns of its own (its boxes and compartments as a parent of
// that many tracks, its item rows flowing down one column of rows and on into
// the next, two rows to a column at least: .pk-list-col). The other cards
// stack in the one-track columns.
// So a suitcase with one long compartment and four short ones, five tracks
// wide, has the four short ones stacked in one track and the long one across
// the other four, its rows in four columns; two tracks wide, the long one in
// one and the short ones stacked in the other.
//
// Order. A parent's cards come in reading order (the sort, containers first;
// list/model.js). The cards that stack keep it: the first stacking column
// holds the first of them, top to bottom, the next column the next ones. A
// card that has a column to itself is taken out of that run, and the columns
// stand left to right in the order of their first cards. The cards are moved
// into the columns (.pk-col) in that order, so the document's order, and with
// it Tab and what assistive tech reads, is what is on the screen: column by
// column, top to bottom.
//
// Choosing. The cards are measured at one track (every one) and at more
// (only those taller than a column would be on average, at most four of
// them, from the tallest down). Every way of giving the tallest few a column
// each (of a width that makes the card shorter: no card spans more tracks
// than it can fill) and stacking the rest is tried; of those whose tallest
// column is within a little of the shortest possible, the one with the least
// empty room under its columns wins, then the one that keeps more cards in
// order. Should the columns not take up every track (too few cards), they
// share the width in proportion.
//
// Staying put. A parent that is drawn again with the same cards in the same
// order at the same width keeps its columns as they were, even though a card
// in it has grown or shrunk: adding an entry, opening one container, ticking
// or typing does not send cards from one column to another under the pointer.
// The columns are worked out afresh when the cards there change (one added,
// removed or moved, the sort, the filter), when the width does, and when
// asked ({rebalance}: open or close every container). Rows in columns are
// shared out by count, so they move only when rows come or go.
//
// Paper does not use any of this: the print stylesheet sets the cards of a
// parent in CSS columns (css/list.css), which take them in the document's
// order, down the first column and then the next, and the rows of a list in
// columns as wide as fit. Just before printing (beforeprint), paper() puts
// every parent's cards back in reading order, so that the paper is the same
// from any screen and a card that had a wide column of its own does not
// leave a hole where it would have been; the screen's columns come back
// afterwards (layout() again, which finds them in memory). (Nothing is
// measured for paper: Firefox prints a copy of the page without running a
// script, and Chromium does not lay the page out again for what one changes
// while it prints. A reordering made before either starts is kept.)

export function masonry() {
  // Per parent (data-parent: "top", a container's item id, a compartment's id):
  // {sig: its cards in order, plans: tracks -> {cols: [{keys, span}]}}.
  const memory = new Map();
  let fresh = null; // during one layout: the "parent|tracks" worked out afresh in it

  const isCol = (e) => e.classList.contains('pk-col');
  // Each card's place in the reading order, taken when it is first arranged (straight after it is
  // drawn, the cards are in that order; once in columns, in the screen's).
  const reading = new WeakMap();
  /** A parent's cards, in reading order. */
  function cardsOf(level) {
    const cards = [...level.children].flatMap((c) => (isCol(c) ? [...c.children] : [c]));
    if (cards.some((c) => !reading.has(c))) cards.forEach((c, i) => reading.set(c, i));
    return cards.sort((a, b) => reading.get(a) - reading.get(b));
  }
  /** The parents inside a card: a container's body, or a compartment. */
  const innerOf = (card) => card.querySelectorAll(':scope > .pk-body > .pk-boxes, :scope > .pk-boxes');
  /** The lists of rows of a card. */
  const listsOf = (card) => card.querySelectorAll(':scope > .pk-body > .pk-list, :scope > .pk-list');

  /**
   * Share a list's rows out over n columns, as evenly as they go (the first columns take one more),
   * but with two rows in a column at least: a row alone in a column reads as a table cut up.
   */
  function rows(list, n) {
    const isRowCol = (e) => e.classList.contains('pk-list-col');
    const all = [...list.children].flatMap((c) => (isRowCol(c) ? [...c.children] : [c]));
    const k = Math.min(Math.floor(all.length / 2), Math.max(1, n));
    if (k <= 1) {
      if (list.classList.contains('multi')) { list.replaceChildren(...all); list.classList.remove('multi'); list.style.removeProperty('--list-cols'); }
      return;
    }
    const cols = [...list.children].filter(isRowCol).slice(0, k);
    while (cols.length < k) cols.push(Object.assign(document.createElement('div'), { className: 'pk-list-col' }));
    const per = Math.floor(all.length / k), more = all.length % k;
    cols.forEach((col, i) => {
      const from = i * per + Math.min(i, more);
      const want = all.slice(from, from + per + (i < more ? 1 : 0));
      if (want.length !== col.children.length || want.some((r, j) => col.children[j] !== r)) col.replaceChildren(...want);
    });
    if (list.children.length !== k || cols.some((c, i) => list.children[i] !== c)) list.replaceChildren(...cols);
    list.classList.add('multi');
    list.style.setProperty('--list-cols', String(k));
  }

  /** Lay out what is inside a card for n columns of its own. */
  function inside(card, n, rebalance) {
    for (const l of listsOf(card)) rows(l, n);
    for (const inner of innerOf(card)) arrange(inner, n, rebalance);
  }

  /**
   * Put the cards into columns: cols = [{cards, span}], left to right. tracks
   * (to measure): the parent is that many tracks and the one column spans its first `span`.
   */
  function place(level, cols, tracks = 0) {
    const els = [...level.children].filter(isCol).slice(0, cols.length);
    while (els.length < cols.length) els.push(Object.assign(document.createElement('div'), { className: 'pk-col' }));
    els.forEach((e, i) => {
      const want = cols[i].cards;
      // Only what is not already in place is moved (a moved element loses the focus).
      if (want.length !== e.children.length || want.some((c, j) => e.children[j] !== c)) e.replaceChildren(...want);
      e.style.gridColumn = tracks ? `span ${cols[i].span}` : '';
    });
    if (level.children.length !== els.length || els.some((c, i) => level.children[i] !== c)) level.replaceChildren(...els);
    level.style.setProperty('--cols', String(cols.length));
    level.style.gridTemplateColumns = tracks ? `repeat(${tracks}, minmax(0, 1fr))` : cols.map((c) => `minmax(0, ${c.span}fr)`).join(' ');
  }

  function apply(level, cards, plan, rebalance) {
    const byKey = new Map(cards.map((c) => [c.dataset.key, c]));
    const cols = plan.cols.map((c) => ({ span: c.span, cards: c.keys.map((k) => byKey.get(k)) }));
    place(level, cols);
    for (const col of cols) for (const c of col.cards) inside(c, col.span, rebalance);
  }

  /** Work out a parent's columns for so many tracks (see "Choosing" above). */
  function choose(level, cards, tracks, rebalance) {
    const n = cards.length;
    const keys = cards.map((c) => c.dataset.key);
    if (!n) return { cols: [] };
    if (tracks <= 1) return { cols: [{ keys, span: 1 }] };
    const gap = parseFloat(getComputedStyle(level).columnGap) || 0;
    // h[i][s]: card i's height at s tracks.
    const h = cards.map(() => []);
    const measure = (s, which) => {
      place(level, [{ cards, span: s }], tracks);
      for (const i of which) inside(cards[i], s, rebalance);
      for (const i of which) h[i][s] = cards[i].getBoundingClientRect().height;
    };
    const all = cards.map((_, i) => i);
    measure(1, all);
    const average = (all.reduce((t, i) => t + h[i][1], 0) + gap * (n - tracks)) / tracks;
    const big = [...all].sort((a, b) => h[b][1] - h[a][1] || a - b).filter((i) => h[i][1] > average + 1).slice(0, Math.min(tracks, 4));
    const widest = n === 1 ? tracks : tracks - 1;
    if (big.length) for (let s = 2; s <= widest; s++) measure(s, big);
    // The widths worth giving a card: those that make it shorter than any narrower one does.
    const spans = new Map(big.map((i) => {
      const ok = [1];
      for (let s = 2; s <= widest; s++) if (h[i][s] < h[i][ok[ok.length - 1]] - 4) ok.push(s);
      return [i, ok];
    }));

    const plans = [];
    const consider = (solo, widths) => {
      const rest = all.filter((i) => !solo.includes(i));
      const used = widths.reduce((t, s) => t + s, 0);
      if (rest.length && used >= tracks) return;
      const k = rest.length ? Math.min(tracks - used, rest.length) : 0;
      const cols = solo.map((i, j) => ({ first: i, keys: [keys[i]], span: widths[j], height: h[i][widths[j]] }));
      if (k) {
        const split = columns(rest.map((i) => h[i][1]), k, gap);
        const bounds = [0, ...split.cuts, rest.length];
        for (let c = 0; c < bounds.length - 1; c++) {
          const run = rest.slice(bounds[c], bounds[c + 1]);
          cols.push({ first: run[0], keys: run.map((i) => keys[i]), span: 1, height: run.reduce((t, i) => t + h[i][1], 0) + gap * (run.length - 1) });
        }
      }
      cols.sort((a, b) => a.first - b.first);
      const height = Math.max(...cols.map((c) => c.height));
      const width = cols.reduce((t, c) => t + c.span, 0);
      const empty = cols.reduce((t, c) => t + c.span * (height - c.height), 0) / width;
      plans.push({ cols: cols.map((c) => ({ keys: c.keys, span: c.span })), height, empty, solos: solo.length });
    };
    for (let b = 0; b <= big.length; b++) {
      const solo = big.slice(0, b);
      const widths = [];
      const each = (j, used) => {
        if (j === b) { consider(solo, widths); return; }
        for (const s of spans.get(solo[j])) if (used + s <= tracks) { widths[j] = s; each(j + 1, used + s); }
      };
      each(0, 0);
    }
    const shortest = Math.min(...plans.map((p) => p.height));
    const near = plans.filter((p) => p.height <= shortest * 1.08 + 16);
    near.sort((a, b) => a.empty - b.empty || a.solos - b.solos || a.height - b.height);
    return { cols: near[0].cols };
  }

  function arrange(level, tracks, rebalance) {
    const cards = cardsOf(level);
    const key = level.dataset.parent || '';
    const sig = cards.map((c) => c.dataset.key).join(' ');
    let kept = memory.get(key);
    if (!kept || kept.sig !== sig) memory.set(key, (kept = { sig, plans: new Map() }));
    let plan = kept.plans.get(tracks);
    if (!plan || (rebalance && !fresh.has(`${key}|${tracks}`))) {
      plan = choose(level, cards, tracks, rebalance);
      kept.plans.set(tracks, plan);
      fresh.add(`${key}|${tracks}`);
    }
    apply(level, cards, plan, rebalance);
  }

  /** How many tracks of cards fit across a parent. */
  function fit(level) {
    const cs = getComputedStyle(level);
    const gap = parseFloat(cs.columnGap) || 0;
    const min = parseFloat(cs.getPropertyValue('--card-min')) || 400;
    return Math.max(1, Math.floor((level.clientWidth + gap) / (min + gap)));
  }

  return {
    /** Every parent's cards in reading order, in one column: for paper (see "Paper" above). */
    paper(root) {
      for (const level of root.querySelectorAll('.pk-boxes')) place(level, [{ cards: cardsOf(level), span: 1 }]);
    },
    /** Arrange every parent under root, from the outermost in. */
    layout(root, { rebalance = false } = {}) {
      fresh = new Set();
      for (const level of root.querySelectorAll('.pk-boxes')) {
        if (!level.parentElement.closest('.pk-boxes')) arrange(level, fit(level), rebalance);
      }
      fresh = null;
    },
  };
}

/**
 * Split cards of the given heights, in order, into at most n columns (none of
 * them empty), so that the tallest column is as short as it can be. Returns
 * {cuts: the index of the first card of each column after the first, height:
 * the tallest column's}.
 */
export function columns(heights, n, gap) {
  const m = heights.length;
  n = Math.max(1, Math.min(n, m));
  const pre = [0];
  for (const h of heights) pre.push(pre[pre.length - 1] + h);
  const span = (a, b) => pre[b] - pre[a] + gap * (b - a - 1); // cards a..b-1 in one column
  // best[i]: the shortest tallest column for the first i cards in j columns (j going up to n).
  let best = pre.map((_, i) => (i ? span(0, i) : 0));
  for (let j = 2; j <= n; j++) {
    const next = Array(m + 1).fill(Infinity);
    for (let i = j; i <= m; i++) {
      for (let k = j - 1; k < i; k++) next[i] = Math.min(next[i], Math.max(best[k], span(k, i)));
    }
    best = next;
  }
  const height = best[m];
  // Fill the columns in turn up to that height, keeping a card back for each column still to come.
  const cuts = [];
  let start = 0;
  for (let i = 1; i < m && cuts.length < n - 1; i++) {
    if (span(start, i + 1) > height + 0.5 || m - i <= n - 1 - cuts.length) { cuts.push(i); start = i; }
  }
  return { cuts, height };
}
