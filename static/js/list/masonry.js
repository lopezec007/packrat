// Masonry for the boxes of a list (list/boxes.js): the cards of one parent
// (the containers and compartments inside a container, or the top level of
// the list) are laid out in columns of one width, each card directly under
// the one before it in its column, so that the parent is as short as it can
// reasonably be.
//
//   const m = masonry();
//   m.layout(root, {rebalance})   arrange every .pk-boxes under root (call after drawing)
//
// Order. A parent's cards are in reading order (the sort, containers first;
// list/model.js) and stay so: the first column holds the first cards, top
// to bottom, the second column the next ones, and so on. The cards are moved
// into the columns (.pk-col) in that order, so the document's order, and
// with it Tab and what assistive tech reads, is still the reading order.
// Where the columns break is chosen so that the tallest column is as short
// as it can be (with no column left empty).
//
// Width. As many columns as fit cards of the width the stylesheet asks for
// (--card-min on .pk-boxes; the gap is its column-gap). With fewer cards than
// that, the number of columns (from one to as many as there are cards) that
// makes the parent shortest: a list that is one big container is drawn at
// full width, not in a narrow column beside empty ones.
//
// Staying put. A parent that is drawn again with the same cards in the same
// order at the same width keeps its columns as they were, even though a card
// in it has grown or shrunk: adding an entry, opening one container or
// typing does not send cards from one column to another under the pointer.
// The columns are worked out afresh when the cards there change (one added,
// removed or moved, the sort, the filter), when the width does, and when
// asked ({rebalance}: open or close every container).
//
// Paper does not use any of this: the print stylesheet sets the cards of a
// parent in CSS columns (css/list.css), which take them in the same order,
// down the first column and then the next. (A script cannot do it there:
// Firefox prints a copy of the page without running one, and Chromium does
// not lay the page out again for what one changes while it prints.)

export function masonry() {
  // Per parent (data-parent: "top", a container's item id, a compartment's id):
  // {sig: its cards in order, fit: how many columns fitted, cuts: where its columns begin}.
  const memory = new Map();

  /** A parent's cards, in order (in its columns, or straight inside it before it is first arranged). */
  const cardsOf = (level) => [...level.children].flatMap((c) => (c.classList.contains('pk-col') ? [...c.children] : [c]));
  /** The parents inside a card: a container's body, or a compartment. */
  const innerOf = (card) => card.querySelectorAll(':scope > .pk-body > .pk-boxes, :scope > .pk-boxes');

  /** Put the cards into columns: cuts[i] is the first card of column i + 1. */
  function place(level, cards, cuts) {
    const n = cuts.length + 1;
    const cols = [...level.children].filter((c) => c.classList.contains('pk-col')).slice(0, n);
    while (cols.length < n) cols.push(Object.assign(document.createElement('div'), { className: 'pk-col' }));
    const bounds = [0, ...cuts, cards.length];
    cols.forEach((col, i) => {
      const want = cards.slice(bounds[i], bounds[i + 1]);
      // Only what is not already in place is moved (a moved element loses the focus).
      if (want.length !== col.children.length || want.some((c, j) => col.children[j] !== c)) col.replaceChildren(...want);
    });
    if (level.children.length !== n || cols.some((c, i) => level.children[i] !== c)) level.replaceChildren(...cols);
    level.style.setProperty('--cols', String(n));
  }

  /** How many columns of cards fit across a parent, and the gap between two cards. */
  function measure(level) {
    const cs = getComputedStyle(level);
    const gap = parseFloat(cs.columnGap) || 0;
    const min = parseFloat(cs.getPropertyValue('--card-min')) || 400;
    return { gap, fit: Math.max(1, Math.floor((level.clientWidth + gap) / (min + gap))) };
  }

  function arrange(level, rebalance) {
    const cards = cardsOf(level);
    const key = level.dataset.parent || '';
    const sig = cards.map((c) => c.dataset.key).join(' ');
    const { gap, fit } = measure(level);
    const kept = memory.get(key);
    if (!rebalance && kept && kept.sig === sig && kept.fit === fit) {
      place(level, cards, kept.cuts);
      for (const c of cards) for (const inner of innerOf(c)) arrange(inner, rebalance);
      return;
    }
    if (!cards.length) { place(level, cards, []); memory.set(key, { sig, fit, cuts: [] }); return; }
    // The column counts to try: all that fit, or with fewer cards each count up to their number.
    const tries = cards.length < fit ? Array.from({ length: cards.length }, (_, i) => cards.length - i) : [fit];
    let best = null;
    for (const n of tries) {
      // Every card at the width of a column (all in the first, for now), and what is inside each laid out at that width.
      place(level, cards, Array(n - 1).fill(cards.length));
      for (const c of cards) for (const inner of innerOf(c)) arrange(inner, rebalance);
      const heights = cards.map((c) => c.getBoundingClientRect().height);
      const p = { n, ...columns(heights, n, gap) };
      if (!best || p.height < best.height - 1) best = p; // a tie goes to more columns (tried first)
    }
    if (best.n !== tries[tries.length - 1]) {
      // The last count tried was not the best one: lay what is inside out again at the best width.
      place(level, cards, Array(best.n - 1).fill(cards.length));
      for (const c of cards) for (const inner of innerOf(c)) arrange(inner, rebalance);
    }
    place(level, cards, best.cuts);
    memory.set(key, { sig, fit, cuts: best.cuts });
  }

  return {
    /** Arrange every parent under root, from the outermost in. */
    layout(root, { rebalance = false } = {}) {
      for (const level of root.querySelectorAll('.pk-boxes')) {
        if (!level.parentElement.closest('.pk-boxes')) arrange(level, rebalance);
      }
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
