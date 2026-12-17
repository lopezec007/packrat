// The cards of a list (static/js/list/masonry.js, css/list.css): within one
// parent (the top level, the inside of a container, a compartment) the cards
// are in columns that fill the parent's width, as many tracks as fit; a
// column holding several cards is one track wide, and only a card alone in
// its column may span more; each card sits right under the one above it; the
// columns stand left to right in the document (so Tab goes column by column,
// as the eye does), the cards that stack keep their reading order; and the
// columns stay put while a card grows. The items packed straight into a parent
// that has cards too (at the top level, the box of what is in no container)
// come after the cards: under some of the columns next to each other, where
// there is room, or beside them in a column of their own.
import { test, expect, openList, row, box, rowNames, saved, sideways } from './helpers.js';

// Eight top-level containers of very different sizes (so that the columns have
// something to balance), one with boxes and compartments of its own, and a few
// loose items.
const BIG = [
  ['Car', null], ['Camp Bin', 'Car'], ['Tent, 3-Person', 'Camp Bin'], ['Sleeping Bag', 'Camp Bin'], ['Camp Stove', 'Camp Bin'],
  ['Cooler', 'Car'], ['Water', 'Cooler'], ['Snacks', 'Cooler'], ['Camp Chair', 'Car'], ['Lantern, Gas', 'Car'],
  ['Blue Backpack', null], ['Rain Jacket', 'Blue Backpack'], ['Socks', 'Blue Backpack'], ['T-Shirt', 'Blue Backpack'], ['Trousers', 'Blue Backpack'],
  ['Daypack', null], ['Passport', 'Daypack', { compartment: 'Front Pocket' }], ['Camera', 'Daypack', { compartment: 'Main' }],
  ['Power Bank', 'Daypack', { compartment: 'Main' }], ['Hygiene Kit', 'Daypack'], ['Toothbrush', 'Hygiene Kit'], ['Comb', 'Hygiene Kit'],
  ['Suitcase, Large', null], ['Down Jacket', 'Suitcase, Large', { compartment: 'Main' }],
  ['Hall Closet', null], ['Gloves', 'Hall Closet'], ['Wool Hat', 'Hall Closet'], ['Sun Hat', 'Hall Closet'], ['Frisbee', 'Hall Closet'], ['Picnic Blanket', 'Hall Closet'],
  ['Kitchen Pantry', null], ['Coffee, Ground', 'Kitchen Pantry'],
  ['Bedroom Dresser', null], ['Thermal Base Layer', 'Bedroom Dresser'],
  ['Middle TV Cabinet', null], ['Phone Charger', 'Middle TV Cabinet'], ['Power Adapter, EU', 'Middle TV Cabinet'],
  ['Headlamp', null], ['Water Bottle', null], ['Sunscreen', null],
];

/** Wait for a new width to be taken up (the columns are worked out again on the next frame). */
const settled = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));

/**
 * Every parent on the page with its cards: [{parent, n, gap, min, width, cols: [[{key, x, y, w, h}]], dom: [key], tail}].
 * dom is the order of the cards in the document; cols the cards column by column, top to bottom; tail
 * the parent's own items ({x, y, w, h, last: nothing comes after it in the parent}), null without any.
 */
const parents = async (page) => (await settled(page)) || page.locator('.pack .pk-boxes').evaluateAll((levels) => levels.map((level) => {
  const cs = getComputedStyle(level);
  const r = (e) => { const b = e.getBoundingClientRect(); return { key: e.dataset.key, x: b.x, y: b.y, w: b.width, h: b.height }; };
  const cols = [...level.children].filter((c) => c.classList.contains('pk-col')).map((c) => [...c.children].map(r));
  const tail = [...level.children].find((c) => c.classList.contains('pk-tail'));
  return {
    tail: tail ? { ...r(tail), key: 'the items', last: tail === level.lastElementChild } : null,
    parent: level.dataset.parent, gap: parseFloat(cs.columnGap), min: parseFloat(cs.getPropertyValue('--card-min')), width: level.clientWidth,
    top: level.getBoundingClientRect().y, left: level.getBoundingClientRect().x + parseFloat(cs.paddingLeft), cols, dom: [...level.querySelectorAll(':scope > .pk-col > *')].map((e) => e.dataset.key),
    stray: [...level.children].filter((c) => !c.classList.contains('pk-col') && c !== tail).length,
  };
}));

/** What every parent must be, whatever the width. order: the cards' keys in reading order, per parent (when known). */
function checkParents(all, width, order = {}) {
  for (const p of all) {
    const what = `${p.parent} at ${width}px`;
    const cards = p.cols.flat();
    expect(p.stray, `${what}: every card is in a column`).toBe(0);
    if (!cards.length) continue;
    // No more columns than cards, none empty.
    expect(p.cols.length, `${what}: columns`).toBeLessThanOrEqual(cards.length);
    for (const col of p.cols) expect(col.length, `${what}: an empty column`).toBeGreaterThan(0);
    // The columns fill the width, left to right, a gap apart; each card is as wide as its column.
    const narrow = Math.min(...p.cols.map((col) => col[0].w));
    p.cols.forEach((col, i) => {
      const x = i ? p.cols[i - 1][0].x + p.cols[i - 1][0].w + p.gap : p.left;
      expect(Math.abs(col[0].x - x), `${what}: column ${i + 1} is where it belongs`).toBeLessThan(1.5);
      expect(Math.abs(col[0].y - p.top), `${what}: column ${i + 1} starts at the top`).toBeLessThan(1.5);
      // A column of several cards is one track wide: only a card alone may be wider.
      if (col.length > 1) expect(col[0].w - narrow, `${what}: column ${i + 1} holds ${col.length} cards and is wider than a track`).toBeLessThan(1.5);
      col.forEach((c, j) => {
        expect(Math.abs(c.x - col[0].x), `${what}: ${c.key} is in line with its column`).toBeLessThan(1);
        expect(Math.abs(c.w - col[0].w), `${what}: ${c.key} is as wide as its column`).toBeLessThan(1);
        if (j) expect(Math.abs(c.y - (col[j - 1].y + col[j - 1].h + p.gap)), `${what}: ${c.key} is right under ${col[j - 1].key}`).toBeLessThan(1.5);
      });
    });
    const last = p.cols[p.cols.length - 1][0];
    // The parent's own items: after the cards in the document, and either beside them, in a last column of
    // their own, or under columns that are next to each other: as wide as those, right under the tallest.
    const beside = !!p.tail && Math.abs(p.tail.y - p.top) < 1.5 && p.tail.x > last.x + last.w;
    if (p.tail) {
      expect(p.tail.last, `${what}: the items come last`).toBe(true);
      if (beside) expect(Math.abs(p.tail.x - (last.x + last.w + p.gap)), `${what}: the items' column is next to the last one`).toBeLessThan(1.5);
      else {
        const over = p.cols.filter((col) => col[0].x > p.tail.x - 1.5 && col[0].x + col[0].w < p.tail.x + p.tail.w + 1.5);
        expect(over.length, `${what}: the items are under whole columns`).toBeGreaterThan(0);
        expect(Math.abs(over[0][0].x - p.tail.x), `${what}: the items start where a column does`).toBeLessThan(1.5);
        const end = over[over.length - 1][0];
        expect(Math.abs(end.x + end.w - (p.tail.x + p.tail.w)), `${what}: the items end where a column does`).toBeLessThan(1.5);
        const bottom = Math.max(...over.map((col) => col[col.length - 1].y + col[col.length - 1].h));
        expect(Math.abs(p.tail.y - (bottom + p.gap)), `${what}: the items are right under the columns above them`).toBeLessThan(1.5);
      }
    }
    const right = beside ? p.tail.x + p.tail.w : last.x + last.w;
    expect(Math.abs(right - (p.left + p.width)), `${what}: the columns fill the width`).toBeLessThan(1.5);
    // Nothing overlaps.
    if (p.tail) cards.push(p.tail);
    for (const a of cards) for (const b of cards) {
      if (a === b) continue;
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;
      expect(overlap, `${what}: ${a.key} and ${b.key} overlap`).toBe(false);
    }
    // The document's order is the screen's: down the first column, then the next.
    expect(p.cols.flat().map((c) => c.key), `${what}: order`).toEqual(p.dom);
    if (p.tail) cards.pop();
    // The cards that share columns with others keep their reading order.
    if (order[p.parent]) {
      const stacked = p.cols.filter((col) => col.length > 1 || col[0].w - narrow < 1.5).flat().map((c) => c.key);
      expect(stacked, `${what}: the stacked cards in reading order`).toEqual(order[p.parent].filter((k) => stacked.includes(k)));
    }
  }
}

/** How many tracks a parent's columns take: each column's width in tracks, added up (with the items' own column, if they have one). */
const tracksOf = (p) => {
  const fit = Math.max(1, Math.floor((p.width + p.gap) / (p.min + p.gap)));
  const track = (p.width - (fit - 1) * p.gap) / fit;
  const widths = p.cols.map((col) => col[0].w);
  if (p.tail && Math.abs(p.tail.y - p.top) < 1.5 && p.tail.x > p.left + 1.5) widths.push(p.tail.w);
  return { fit, used: widths.reduce((t, w) => t + Math.round((w + p.gap) / (track + p.gap)), 0) };
};

test('within each parent the cards fill the width in columns, a column of several one track wide, in reading order', async ({ page, pack }) => {
  const list = await pack.list('Masonry', BIG);
  const id = (name) => `b${list.rows.find((r) => r.item === name && r.container === null).id}`;
  // The top level: the containers by name, then what is in no container.
  const tops = ['Bedroom Dresser', 'Blue Backpack', 'Car', 'Daypack', 'Hall Closet', 'Kitchen Pantry', 'Middle TV Cabinet', 'Suitcase, Large'];
  for (const [width, columns] of [[2300, 4], [1750, 3], [1200, 2], [600, 1]]) { // (a card is 500px wide at least)
    await page.setViewportSize({ width, height: 900 });
    await openList(page, list);
    const all = await parents(page);
    checkParents(all, width, { top: tops.map(id) });
    const top = all.find((p) => p.parent === 'top');
    // As many tracks as fit, every one of them used (by one column each, or one wider column).
    expect(tracksOf(top), `top-level tracks at ${width}px`).toEqual({ fit: columns, used: columns });
    // Reading (and Tab) order is the document's: the first column's entries before the second's.
    const names = await rowNames(page);
    expect(names.indexOf('Bedroom Dresser')).toBe(0);
    expect(names.indexOf('Thermal Base Layer')).toBeLessThan(names.indexOf('Blue Backpack'));
    expect(names.indexOf('Suitcase, Large')).toBeLessThan(names.indexOf('Headlamp'));
    // Nothing runs off the side; on a phone every parent is one column.
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    if (width <= 760) for (const p of all) expect(p.cols.length, `${p.parent} on a phone`).toBeLessThanOrEqual(1);
  }
  // A parent inside a container: the car's boxes, and the daypack's compartments with its kit.
  await page.setViewportSize({ width: 1900, height: 900 });
  await openList(page, list);
  const car = (await parents(page)).find((p) => p.cols.flat().some((c) => c.key === id('Car')));
  expect(car).toBeTruthy();
  const daypack = await box(page, 'Daypack').locator(':scope > .pk-body > .pk-boxes > .pk-col > *').evaluateAll((els) => els.map((e) => e.dataset.name || e.querySelector('.row.entry')?.dataset.name));
  expect(daypack).toEqual(['Main', 'Front Pocket', 'Side Pocket', 'Hygiene Kit']); // the compartments (in the order they were made), then the boxes
});

test('how wide the columns are to be is set from the list\'s menu, followed as it is changed, and remembered', async ({ page, pack }) => {
  const list = await pack.list('Width', BIG);
  await page.setViewportSize({ width: 1750, height: 900 });
  await openList(page, list);
  const top = async () => (await parents(page)).find((p) => p.parent === 'top');
  const widthItem = page.locator('.menu button', { hasText: 'Column width…' });
  expect(tracksOf(await top())).toEqual({ fit: 3, used: 3 }); // 500px, until it is said otherwise

  // The ⋯ menu says the width in effect, and opens the panel that sets it: a slider and the number.
  await page.locator('#btn-list-menu').click();
  await expect(widthItem.locator('.menu-hint')).toHaveText('500px');
  await widthItem.click();
  const panel = page.locator('.col-width-panel'), number = panel.locator('#col-width'), range = panel.locator('#col-width-range');
  await expect(number).toHaveValue('500');
  await expect(number).toBeFocused();
  await expect(range).toHaveValue('500');
  await expect(panel.locator('#col-width-reset')).toBeDisabled();
  // A width typed is taken as it stands, with the panel still open: fewer, wider columns, which still fill the page.
  await number.fill('800');
  let t = await top();
  expect(t.min).toBe(800);
  expect(tracksOf(t)).toEqual({ fit: 2, used: 2 });
  for (const col of t.cols) expect(col[0].w).toBeGreaterThanOrEqual(800);
  checkParents(await parents(page), 1750);
  await expect(range).toHaveValue('800');
  await expect(panel).toBeVisible();
  // The slider: narrower columns, and more of them.
  await range.evaluate((e) => { e.value = '340'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await expect(number).toHaveValue('340');
  t = await top();
  expect(t.min).toBe(340);
  expect(tracksOf(t).fit).toBeGreaterThan(3);
  expect(tracksOf(t).used).toBe(tracksOf(t).fit);
  for (const col of t.cols) expect(col[0].w).toBeGreaterThanOrEqual(340);
  checkParents(await parents(page), 1750);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  // What is no width is not taken (the number is marked, the list stays), and is put right when the box is left.
  await number.fill('50');
  await expect(number).toHaveClass(/invalid/);
  expect((await top()).min).toBe(340);
  await number.blur();
  await expect(number).toHaveValue('300');
  expect((await top()).min).toBe(300);
  // Wider than the page: one column.
  await number.fill('2400');
  t = await top();
  expect(tracksOf(t)).toEqual({ fit: 1, used: 1 });
  expect(t.cols.length).toBe(1);
  // Back to the default.
  await panel.locator('#col-width-reset').click();
  await expect(number).toHaveValue('500');
  await expect(panel.locator('#col-width-reset')).toBeDisabled();
  expect(tracksOf(await top())).toEqual({ fit: 3, used: 3 });

  // Enter closes the panel; the width is this browser's, for every list, and outlasts the page.
  await number.fill('760');
  await number.press('Enter');
  await expect(panel).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.pack .pk-boxes').first()).toBeVisible();
  t = await top();
  expect(t.min).toBe(760);
  expect(tracksOf(t)).toEqual({ fit: 2, used: 2 });
  await page.locator('#btn-list-menu').click();
  await expect(widthItem.locator('.menu-hint')).toHaveText('760px');
  await page.keyboard.press('Escape');
  const other = await pack.list('Width', BIG.slice(0, 20));
  await openList(page, other);
  expect((await top()).min).toBe(760);
  // A phone has one column whatever was asked for.
  await page.setViewportSize({ width: 400, height: 800 });
  for (const p of await parents(page)) expect(p.cols.length, `${p.parent} on a phone`).toBeLessThanOrEqual(1);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test('the columns stay put while a card grows, and change when the cards do', async ({ page, pack }) => {
  const list = await pack.list('Steady', BIG);
  await page.setViewportSize({ width: 1500, height: 900 });
  await openList(page, list);
  const columnsNow = async () => (await parents(page)).find((p) => p.parent === 'top').cols.map((col) => col.map((c) => c.key));
  const before = await columnsNow();
  // A card in the first column grows by a row being added to it (and the add-entry row it brings), and by notes.
  const first = await box(page, 'Bedroom Dresser');
  const h0 = (await first.boundingBox()).height;
  await row(page, 'Bedroom Dresser').hover();
  await row(page, 'Bedroom Dresser').locator('button.add-inside').click();
  await page.keyboard.type('socks');
  await page.locator('.combo-opt', { hasText: 'Socks' }).first().click();
  const done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  await done;
  await expect(box(page, 'Bedroom Dresser').locator('.row.entry[data-name="Socks"]')).toBeVisible();
  expect((await first.boundingBox()).height).toBeGreaterThan(h0 + 20);
  expect(await columnsNow()).toEqual(before);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  expect(await columnsNow()).toEqual(before);
  // A new card (a container added at the top level) is a change of the cards: they are laid out afresh, and still in order.
  await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: pack.itemId('Garage'), container_id: null } });
  await page.reload();
  await expect(row(page, 'Garage')).toBeVisible();
  const after = (await columnsNow()).flat();
  expect(after.length).toBe(before.flat().length + 1);
  checkParents(await parents(page), 1500);
});

test('drag and drop works across columns, onto a card and out to the top level', async ({ page, pack }) => {
  const list = await pack.list('Drag across', BIG);
  // (Tall enough for the whole list: a drag that scrolls the page to its target can start from the wrong row.)
  await page.setViewportSize({ width: 1500, height: 2000 });
  await openList(page, list);
  const top = (await parents(page)).find((p) => p.parent === 'top');
  const columnOf = (key) => top.cols.findIndex((col) => col.some((c) => c.key === key));
  const key = (name) => `b${list.rows.find((r) => r.item === name && r.container === null).id}`;
  // The two cards are in different columns.
  expect(columnOf(key('Bedroom Dresser'))).toBe(0);
  expect(columnOf(key('Suitcase, Large'))).toBe(top.cols.length - 1);
  // Over a card in another column, that card is outlined as the place the drop goes; dropped, the entry moves there.
  await row(page, 'Thermal Base Layer').locator('.item-name').hover();
  await page.mouse.down();
  const to = await row(page, 'Suitcase, Large').locator('.item-name').boundingBox();
  await page.mouse.move(to.x + 5, to.y + 5, { steps: 8 });
  await expect(box(page, 'Suitcase, Large')).toHaveClass(/drop-target/);
  let done = saved(page);
  await page.mouse.up();
  await done;
  expect((await pack.fetch(list.id)).entry('Thermal Base Layer').container).toBe('Suitcase, Large');
  await expect(box(page, 'Suitcase, Large').locator('.row.entry[data-name="Thermal Base Layer"]')).toBeVisible();
  // A whole card (by its heading) into a card in another column, and back out to the top level.
  done = saved(page);
  await row(page, 'Kitchen Pantry').locator('.item-name').dragTo(row(page, 'Blue Backpack').locator('.item-name'));
  await done;
  expect((await pack.fetch(list.id)).entry('Kitchen Pantry').container).toBe('Blue Backpack');
  await expect(box(page, 'Blue Backpack').locator('.row.entry[data-name="Coffee, Ground"]')).toBeVisible();
  done = saved(page);
  await row(page, 'Kitchen Pantry').locator('.item-name').dragTo(row(page, 'Headlamp').locator('.item-name'));
  await done;
  expect((await pack.fetch(list.id)).entry('Kitchen Pantry').container).toBeNull();
  checkParents(await parents(page), 1500);
});

// A container with a tall box and a short one, and a few items of its own: the car.
const HOLE = [
  ['Car', null], ['Camp Bin', 'Car'], ['Cooler', 'Car'], ['Water', 'Cooler'],
  ...['Tent, 3-Person', 'Sleeping Bag', 'Camp Stove', 'Headlamp', 'Rain Jacket', 'Socks', 'T-Shirt', 'Trousers', 'Gloves', 'Wool Hat'].map((n) => [n, 'Camp Bin']),
  ['Camp Chair', 'Car'], ['Lantern, Gas', 'Car'],
];

test('the items of a container fill the room under the shorter of its boxes, rather than going under them all', async ({ page, pack }) => {
  const list = await pack.list('Hole', HOLE);
  // Two tracks inside the car: the bin (ten rows) in one, the cooler (one row) in the other.
  await page.setViewportSize({ width: 1250, height: 900 });
  await openList(page, list);
  const car = async () => (await parents(page)).find((p) => p.parent === `c${list.rows.find((r) => r.item === 'Car').id}`); // (a level is known by its container's entry)
  let p = await car();
  checkParents(await parents(page), 1250);
  expect(p.cols.map((col) => col.length)).toEqual([1, 1]);
  const [bin, cooler] = p.cols.map((col) => col[0]);
  expect(bin.h).toBeGreaterThan(cooler.h + 100);
  // The car's two items are under the cooler, beside the bin: the car is no taller than its bin makes it.
  expect(await box(page, 'Car').locator(':scope > .pk-body > .pk-boxes > .pk-tail .row.entry').evaluateAll((els) => els.map((e) => e.dataset.name))).toEqual(['Camp Chair', 'Lantern, Gas']);
  expect(Math.abs(p.tail.x - cooler.x)).toBeLessThan(1.5);
  expect(Math.abs(p.tail.w - cooler.w)).toBeLessThan(1.5);
  expect(Math.abs(p.tail.y - (cooler.y + cooler.h + p.gap))).toBeLessThan(1.5);
  expect(p.tail.y + p.tail.h).toBeLessThanOrEqual(bin.y + bin.h + 1.5);
  // They come last in reading order, after everything in the boxes.
  expect((await rowNames(page)).slice(-2)).toEqual(['Camp Chair', 'Lantern, Gas']);
  // Their rows go by the width they have, not the car's: a row under one box is as narrow as that box, and takes two lines.
  expect((await row(page, 'Camp Chair').boundingBox()).height).toBeGreaterThan(40);

  // On a phone there is one column, and the items are under it.
  await page.setViewportSize({ width: 600, height: 900 });
  p = await car();
  checkParents(await parents(page), 600);
  expect(p.cols.length).toBe(1);
  expect(p.tail.y).toBeGreaterThan(p.cols[0][1].y + p.cols[0][1].h);

  // Paper has the items after the container's boxes, as they are drawn; the screen takes them back in afterwards.
  await page.setViewportSize({ width: 1250, height: 900 });
  await settled(page);
  const after = () => box(page, 'Car').locator(':scope > .pk-body > .pk-boxes + .pk-tail').count();
  expect(await after()).toBe(0);
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  expect(await after()).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  expect(await after()).toBe(0);
  p = await car();
  expect(Math.abs(p.tail.x - p.cols[1][0].x)).toBeLessThan(1.5);
});

// A container with compartments and a box of its own, and nothing packed straight into it.
const STAY = [
  ['Daypack', null], ['Passport', 'Daypack', { compartment: 'Front Pocket' }], ['Camera', 'Daypack', { compartment: 'Main' }],
  ['Power Bank', 'Daypack', { compartment: 'Main' }], ['Hygiene Kit', 'Daypack'], ['Toothbrush', 'Hygiene Kit'], ['Comb', 'Hygiene Kit'],
];

test('a container\'s first item of its own leaves its boxes and compartments in their columns', async ({ page, pack }) => {
  const list = await pack.list('First', STAY);
  await page.setViewportSize({ width: 1300, height: 900 });
  await openList(page, list);
  const pack0 = async () => (await parents(page)).find((p) => p.parent === `c${list.rows.find((r) => r.item === 'Daypack').id}`);
  let p = await pack0();
  const before = p.cols.map((col) => col.map((c) => c.key));
  expect(before.length).toBeGreaterThan(1);
  expect(p.tail).toBeFalsy();
  // An item straight into the daypack, in no compartment.
  await row(page, 'Daypack').hover();
  await row(page, 'Daypack').locator('button.add-inside').click();
  await page.keyboard.type('socks');
  await page.locator('.combo-opt', { hasText: 'Socks' }).first().click();
  const done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  await done;
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(box(page, 'Daypack').locator(':scope > .pk-body > .pk-boxes > .pk-tail .row.entry[data-name="Socks"]')).toBeVisible();
  p = await pack0();
  expect(p.cols.map((col) => col.map((c) => c.key))).toEqual(before);
  expect(p.tail).toBeTruthy();
  checkParents(await parents(page), 1300);
  // And when it goes again.
  await row(page, 'Socks').hover();
  const gone = saved(page, 'DELETE');
  await row(page, 'Socks').locator('button.delete').click();
  await gone;
  await expect(row(page, 'Socks')).toHaveCount(0);
  p = await pack0();
  expect(p.cols.map((col) => col.map((c) => c.key))).toEqual(before);
  expect(p.tail).toBeFalsy();
  checkParents(await parents(page), 1300);
});
