// Masonry for the boxes of a list (list/boxes.js): the cards of one parent
// (the containers and compartments inside a container, or the top level of
// the list) are laid out in columns, each card directly under the one before
// it in its column, so that the parent is as short as it can reasonably be
// and leaves little empty.
//
//   const m = masonry();
//   m.layout(root, {rebalance})   arrange every .pk-boxes under root (call after drawing)
//   m.paper(root)                 put everything back in reading order, for paper
//
// Tracks. A parent is as many tracks wide as fit cards of the width asked
// for (--card-min: the stylesheet's, or on a list the reader's own, which
// list/boxes.js sets on the page; the gap is the parent's column-gap), at
// the top level; inside a card, as many tracks as the card spans. A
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
// The items. What a parent holds besides its cards, the items packed straight
// into it (.pk-tail: the list of them, drawn after the parent's cards; at the
// top level the box of what is in no container), is not one of the cards: it
// comes after them all, and goes where there is room. That is under a run of
// columns next to each other, as wide as they are together, its rows in as
// many columns: the run that leaves the parent shortest (under a short column
// beside a tall one, when the items fit in the room that is empty there), and
// of those that come to the same the widest, then the leftmost; under all the
// columns, across the whole width, when no run does better. Or it is beside
// the cards, in a last column of its own, one track wide or several. Which it
// is to be is chosen together with the columns: a way of arranging the cards
// is judged by how tall the parent is, and how much of it is empty, with its
// items in place. (In the page the list is moved in among the parent's
// columns, as the last of its children, and placed with the grid: the
// columns it is not under run down past it.)
//
// Staying put. A parent that is drawn again with the same cards in the same
// order at the same width keeps its columns as they were, even though a card
// in it has grown or shrunk: adding an entry, opening one container, ticking
// or typing does not send cards from one column to another under the pointer.
// The columns are worked out afresh when the cards there change (one added,
// removed or moved, the sort, the filter), when the width does, and when
// asked ({rebalance}: open or close every container). The items stay under
// the columns they were under, however many there come to be; and when a
// parent's first item comes, or its last one goes, its cards stay in their
// columns too: the items are put under the run of those columns that suits
// them (never in a column of their own, which would take room from the
// cards). Rows in columns are shared out by count, so they move only when
// rows come or go.
//
// Paper does not use any of this: the print stylesheet sets the cards of a
// parent in CSS columns (css/list.css), which take them in the document's
// order, down the first column and then the next, and the rows of a list in
// columns as wide as fit. Just before printing (beforeprint), paper() puts
// every parent's cards back in reading order, so that the paper is the same
// from any screen and a card that had a wide column of its own does not
// leave a hole where it would have been, and the items of a parent back after
// its cards, where they were drawn; the screen's columns come back
// afterwards (layout() again, which finds them in memory). (Nothing is
// measured for paper: Firefox prints a copy of the page without running a
// script, and Chromium does not lay the page out again for what one changes
// while it prints. A reordering made before either starts is kept.)

export function masonry() {
  // Per parent (data-parent: "top", a container's entry, a compartment of one):
  // {sig: its cards in order, plans: tracks -> {cols: [{keys, span}], tail}}. tail: where the parent's
  // items go, {from, to} (under those columns) or {own} (a column of their own, that many tracks); null without any.
  const memory = new Map();
  let fresh = null; // during one layout: the "parent|tracks" worked out afresh in it

  const isCol = (e) => e.classList.contains('pk-col');
  const isTail = (e) => e.classList.contains('pk-tail');
  // The tails that were drawn after their parent (a container's items) and taken in among its columns.
  const adopted = new WeakSet();
  // Each card's place in the reading order, taken when it is first arranged (straight after it is
  // drawn, the cards are in that order; once in columns, in the screen's).
  const reading = new WeakMap();
  /** A parent's cards, in reading order. */
  function cardsOf(level) {
    const cards = [...level.children].flatMap((c) => (isCol(c) ? [...c.children] : isTail(c) ? [] : [c]));
    if (cards.some((c) => !reading.has(c))) cards.forEach((c, i) => reading.set(c, i));
    return cards.sort((a, b) => reading.get(a) - reading.get(b));
  }
  /** The parents inside a card: a container's body, or a compartment. */
  const innerOf = (card) => card.querySelectorAll(':scope > .pk-body > .pk-boxes, :scope > .pk-boxes');
  /** The lists of rows of a card (but for the one that goes among its cards: tailOf). */
  const listsOf = (card) => card.querySelectorAll(':scope > .pk-body > .pk-list:not(.pk-tail), :scope > .pk-list:not(.pk-tail)');
  /**
   * A parent's items (see "The items" above): the last thing in it, or, as it is drawn, the thing
   * right after it. Null when it has none.
   */
  function tailOf(level) {
    const last = level.lastElementChild;
    if (last && isTail(last)) return last;
    const next = level.nextElementSibling;
    if (next && isTail(next)) { adopted.add(next); return next; }
    return null;
  }
  /** The list of rows in a tail (the tail itself, or the list in the box of what is in no container). */
  const tailList = (tail) => (tail.classList.contains('pk-list') ? tail : tail.querySelector(':scope > .pk-list'));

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
   * Put the cards into columns: cols = [{cards, span}], left to right, with the parent's items (if it
   * has any) after them: under the columns where.from to where.to (all of them, when not said), or
   * in a column of their own of where.own tracks.
   * tracks (to measure): the parent is that many tracks and the one column spans its first `span`.
   */
  function place(level, cols, tracks = 0, where = null) {
    const tail = tailOf(level);
    const own = (tail && where && where.own) || 0;
    const from = where && !own ? where.from : 0, to = where && !own ? where.to : cols.length - 1;
    // With items under some of the columns, the grid has two rows: the columns, and the items; a
    // column the items are not under runs down both.
    const under = !!tail && !tracks && !own && cols.length > 0;
    const els = [...level.children].filter(isCol).slice(0, cols.length);
    while (els.length < cols.length) els.push(Object.assign(document.createElement('div'), { className: 'pk-col' }));
    els.forEach((e, i) => {
      const want = cols[i].cards;
      // Only what is not already in place is moved (a moved element loses the focus).
      if (want.length !== e.children.length || want.some((c, j) => e.children[j] !== c)) e.replaceChildren(...want);
      e.style.gridColumn = tracks ? `span ${cols[i].span}` : tail ? String(i + 1) : '';
      e.style.gridRow = !under ? '' : i >= from && i <= to ? '1' : '1 / span 2';
    });
    const all = tail ? [...els, tail] : els;
    if (level.children.length !== all.length || all.some((c, i) => level.children[i] !== c)) level.replaceChildren(...all);
    level.style.setProperty('--cols', String(cols.length));
    level.style.gridTemplateColumns = tracks ? `repeat(${tracks}, minmax(0, 1fr))`
      : [...cols.map((c) => c.span), ...(own ? [own] : [])].map((n) => `minmax(0, ${n}fr)`).join(' ');
    // (The second row is the one that gives: a column running down both rows makes it taller, not the first.)
    level.style.gridTemplateRows = under ? 'auto 1fr' : '';
    if (tail) {
      tail.style.gridRow = under ? '2' : own && !tracks ? '1' : '';
      tail.style.gridColumn = under ? `${from + 1} / ${to + 2}` : own && !tracks ? String(cols.length + 1) : '1 / -1';
    }
  }

  /**
   * How many columns of rows the items get under columns that are `span` tracks of the `used` the
   * parent's columns take, in a parent of `tracks`: as many as the tracks they are wide (columns
   * that do not take up every track share the width, so the items are wider than the span says).
   */
  const tailSpan = (span, used, tracks) => Math.max(1, Math.floor((span * tracks) / Math.max(used, 1) + 1e-6));

  function apply(level, cards, plan, tracks, rebalance) {
    const byKey = new Map(cards.map((c) => [c.dataset.key, c]));
    const cols = plan.cols.map((c) => ({ span: c.span, cards: c.keys.map((k) => byKey.get(k)) }));
    place(level, cols, 0, plan.tail);
    for (const col of cols) for (const c of col.cards) inside(c, col.span, rebalance);
    const tail = tailOf(level);
    if (!tail) return;
    const where = plan.tail || { from: 0, to: cols.length - 1 };
    const used = cols.reduce((t, c) => t + c.span, 0) + (where.own || 0);
    const wide = where.own || cols.slice(where.from, where.to + 1).reduce((t, c) => t + c.span, 0);
    rows(tailList(tail), cols.length ? tailSpan(wide, used, tracks) : tracks);
  }

  /**
   * Where the items go under columns of these heights and spans ([{height, span}], left to right):
   * under the run of them that leaves the parent shortest; of those that come to the same, the
   * widest, then the leftmost. t[s]: how tall the items are at s tracks. Returns {from, to, span:
   * the tracks the items are wide, height: the parent's}.
   */
  function underWhich(cols, t, gap, tracks) {
    const tallest = Math.max(...cols.map((c) => c.height));
    const used = cols.reduce((sum, c) => sum + c.span, 0);
    let best = null;
    for (let from = 0; from < cols.length; from++) {
      let top = 0, wide = 0;
      for (let to = from; to < cols.length; to++) {
        top = Math.max(top, cols[to].height);
        wide += cols[to].span;
        const span = tailSpan(wide, used, tracks);
        const height = Math.max(tallest, top + gap + t[span]);
        if (!best || height < best.height - 1 || (height <= best.height + 1 && wide > best.wide)) best = { from, to, wide, span, height };
      }
    }
    return best;
  }

  /** Work out a parent's columns for so many tracks (see "Choosing" above). */
  function choose(level, cards, tracks, rebalance) {
    const n = cards.length;
    const keys = cards.map((c) => c.dataset.key);
    const tail = tailOf(level);
    if (!n) return { cols: [], tail: null };
    if (tracks <= 1) return { cols: [{ keys, span: 1 }], tail: tail ? { from: 0, to: 0 } : null };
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
    // t[s]: the items' height at s tracks (their rows in as many columns).
    const t = [];
    if (tail) {
      for (let s = 1; s <= tracks; s++) {
        tail.style.gridColumn = `span ${s}`;
        rows(tailList(tail), s);
        t[s] = tail.getBoundingClientRect().height;
      }
    }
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
    // own: the tracks kept for the items in a column of their own (0: they go under the cards' columns).
    const consider = (solo, widths, own) => {
      const rest = all.filter((i) => !solo.includes(i));
      const used = widths.reduce((sum, s) => sum + s, 0);
      const room = tracks - own;
      if (rest.length && used >= room) return;
      const k = rest.length ? Math.min(room - used, rest.length) : 0;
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
      const under = tail && !own ? underWhich(cols, t, gap, tracks) : null;
      const height = under ? under.height : Math.max(...cols.map((c) => c.height), own ? t[own] : 0);
      const width = cols.reduce((sum, c) => sum + c.span, 0) + own;
      // The room left empty under the columns: less what the items take up of it, or with what is left under theirs.
      const empty = (cols.reduce((sum, c) => sum + c.span * (height - c.height), 0)
        + (own ? own * (height - t[own]) : under ? -under.wide * (t[under.span] + gap) : 0)) / width;
      plans.push({
        cols: cols.map((c) => ({ keys: c.keys, span: c.span })), tail: own ? { own } : under && { from: under.from, to: under.to },
        height, empty, solos: solo.length,
      });
    };
    for (let own = 0; own <= (tail ? tracks - 1 : 0); own++) {
      for (let b = 0; b <= big.length; b++) {
        const solo = big.slice(0, b);
        const widths = [];
        const each = (j, used) => {
          if (j === b) { consider(solo, widths, own); return; }
          for (const s of spans.get(solo[j])) if (used + s <= tracks - own) { widths[j] = s; each(j + 1, used + s); }
        };
        each(0, 0);
      }
    }
    const shortest = Math.min(...plans.map((p) => p.height));
    const near = plans.filter((p) => p.height <= shortest * 1.08 + 16);
    near.sort((a, b) => a.empty - b.empty || a.solos - b.solos || a.height - b.height);
    return { cols: near[0].cols, tail: near[0].tail };
  }

  /**
   * Where the items of a parent go under columns that are staying as they are (the parent's first
   * item has come since they were chosen): measured in place, then as in choose().
   */
  function settle(level, cards, plan, tracks, rebalance) {
    if (!plan.cols.length) return null;
    if (tracks <= 1 || plan.cols.length === 1) return { from: 0, to: plan.cols.length - 1 };
    const tail = tailOf(level);
    apply(level, cards, { cols: plan.cols, tail: null }, tracks, rebalance);
    const gap = parseFloat(getComputedStyle(level).columnGap) || 0;
    const els = [...level.children].filter(isCol);
    const cols = plan.cols.map((c, i) => ({ span: c.span, height: els[i].getBoundingClientRect().height }));
    const t = [];
    level.style.gridTemplateColumns = `repeat(${tracks}, minmax(0, 1fr))`;
    for (let s = 1; s <= tracks; s++) {
      tail.style.gridColumn = `span ${s}`;
      rows(tailList(tail), s);
      t[s] = tail.getBoundingClientRect().height;
    }
    const under = underWhich(cols, t, gap, tracks);
    return { from: under.from, to: under.to };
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
    } else if (!!plan.tail !== !!tailOf(level)) {
      // The parent's first item has come, or its last one gone, since: the cards keep their columns.
      plan = { cols: plan.cols, tail: plan.tail ? null : settle(level, cards, plan, tracks, rebalance) };
      kept.plans.set(tracks, plan);
    }
    apply(level, cards, plan, tracks, rebalance);
  }

  /** How many tracks of cards fit across a parent. */
  function fit(level) {
    const cs = getComputedStyle(level);
    const gap = parseFloat(cs.columnGap) || 0;
    const min = parseFloat(cs.getPropertyValue('--card-min')) || 500;
    return Math.max(1, Math.floor((level.clientWidth + gap) / (min + gap)));
  }

  return {
    /** Every parent's cards in reading order, in one column: for paper (see "Paper" above). */
    paper(root) {
      for (const level of root.querySelectorAll('.pk-boxes')) {
        place(level, [{ cards: cardsOf(level), span: 1 }]);
        // A container's items go back after its cards, where they were drawn (layout() takes them in again).
        const tail = tailOf(level);
        if (tail && adopted.has(tail)) { tail.style.gridRow = ''; tail.style.gridColumn = ''; level.after(tail); }
      }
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
