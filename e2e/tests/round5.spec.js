// 0.5.0: a card much taller than its neighbours spans several tracks with
// its rows in as many columns (static/js/list/masonry.js); things stored in a
// compartment of a container (places.js, the server's storage.go), with no
// "All" in the list of places; a category's icon and colour (caticons.js,
// state.js categoryIcon), shown before the names of its items.
import { test, expect, uid, openList, row, box, saved, toast, sideways } from './helpers.js';

const settled = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));

/** Post entries straight to a list: [[itemId, containerId | null, compartmentId | null], ...]. */
async function fill(request, listId, entries) {
  for (const [item, container, compartment] of entries) {
    const r = await request.post(`/api/lists/${listId}/contents`, { data: { item_id: item, container_id: container, compartment_id: compartment ?? null, quantity: 1 } });
    expect(r.status(), await r.text()).toBe(201);
  }
}

/**
 * The owner's suitcase: five compartments, one with thirty entries and four with one or two.
 * Returns {list, duffel, comps: {name: id}}.
 */
async function fiveCompartments(request, pack) {
  const bags = pack.ref.item_categories.find((c) => c.name === 'Bags').id;
  const clothing = pack.ref.item_categories.find((c) => c.name === 'Clothing').id;
  const duffel = await pack.createRef('items', { name: `Duffel ${uid()}`, item_category_id: bags, is_container: true });
  const comps = {};
  for (const name of ['Shoe Pocket', 'Toiletries Pocket', 'Main Compartment', 'Charger Pocket', 'Document Sleeve']) {
    comps[name] = (await pack.createRef('compartments', { item_id: duffel.id, name })).id;
  }
  const res = await request.post('/api/lists', { data: { name: `Five ${uid()}`, is_template: false } });
  const list = await res.json();
  const made = [];
  for (let i = 1; i <= 21; i++) made.push((await pack.createRef('items', { name: `Piece ${String(i).padStart(2, '0')} ${uid()}`, item_category_id: clothing })).id);
  const demo = ['Socks', 'T-Shirt', 'Trousers', 'Rain Jacket', 'Down Jacket', 'Wool Hat', 'Gloves', 'Thermal Base Layer', 'Sun Hat'].map(pack.itemId);
  await fill(request, list.id, [
    [duffel.id, null],
    ...[...made, ...demo].map((id) => [id, duffel.id, comps['Main Compartment']]),
    [pack.itemId('Camp Chair'), duffel.id, comps['Shoe Pocket']],
    [pack.itemId('Toothbrush'), duffel.id, comps['Toiletries Pocket']], [pack.itemId('Toothpaste'), duffel.id, comps['Toiletries Pocket']],
    [pack.itemId('Phone Charger'), duffel.id, comps['Charger Pocket']], [pack.itemId('Power Bank'), duffel.id, comps['Charger Pocket']],
    [pack.itemId('Passport'), duffel.id, comps['Document Sleeve']],
  ]);
  // (row: the duffel's own entry on the list, which is what the page knows the box by.)
  duffel.row = (await (await request.get(`/api/lists/${list.id}`)).json()).contents.find((c) => c.item_id === duffel.id).id;
  return { list, duffel, comps, cleanup: () => request.delete(`/api/lists/${list.id}`) };
}

/** The duffel's columns: [{x, w, cards: [name], rows: number of row columns of each card}]. */
const columnsOf = (page, duffelRow) => page.locator(`.pk-boxes[data-parent="c${duffelRow}"]`).evaluate((level) => [...level.children].map((col) => {
  const b = col.getBoundingClientRect();
  return {
    x: b.x, w: b.width,
    cards: [...col.children].map((c) => c.dataset.name),
    rowCols: [...col.children].map((c) => { const l = c.querySelector(':scope > .pk-list'); return l && l.classList.contains('multi') ? l.querySelectorAll(':scope > .pk-list-col').length : 1; }),
  };
}));

test('a card much taller than the others spans several tracks, its rows in as many columns; the short ones stack', async ({ page, request, pack }) => {
  const { list, duffel, cleanup } = await fiveCompartments(request, pack);
  try {
    const shorts = ['Shoe Pocket', 'Toiletries Pocket', 'Charger Pocket', 'Document Sleeve'];
    // Five tracks across: the four short ones stacked in one, the long one across the other four with its rows in four columns.
    await page.setViewportSize({ width: 2750, height: 1200 });
    await openList(page, list);
    await settled(page);
    let cols = await columnsOf(page, duffel.row);
    expect(cols.map((c) => c.cards)).toEqual([shorts, ['Main Compartment']]);
    expect(cols[1].w / cols[0].w).toBeGreaterThan(3.8);
    expect(cols[1].w / cols[0].w).toBeLessThan(4.2);
    expect(cols[1].rowCols).toEqual([4]);
    const perColumn = await page.locator('.pk-comp[data-name="Main Compartment"] .pk-list-col').evaluateAll((cs) => cs.map((c) => c.children.length));
    expect(perColumn).toEqual([8, 8, 7, 7]);
    // Each column of rows is a framed list of its own, as far from the next as two cards are from each other.
    const frames = await page.locator('.pk-comp[data-name="Main Compartment"] .pk-list-col').evaluateAll((cs) => cs.map((c) => {
      const b = c.getBoundingClientRect(), st = getComputedStyle(c);
      return { left: b.left, right: b.right, top: b.top, border: [st.borderLeftWidth, st.borderRightWidth, st.borderTopWidth, st.borderBottomWidth].join(' ') };
    }));
    const cardGap = await page.locator(`.pk-boxes[data-parent="c${duffel.row}"]`).evaluate((l) => parseFloat(getComputedStyle(l).columnGap));
    expect(cardGap).toBe(8);
    for (let i = 1; i < frames.length; i++) {
      expect(Math.abs(frames[i].left - frames[i - 1].right - cardGap), `the gap before column ${i + 1} of rows`).toBeLessThan(0.5);
      expect(frames[i].top).toBe(frames[0].top);
    }
    expect(frames.map((f) => f.border)).toEqual(Array(4).fill('1px 1px 1px 1px'));
    // Rows read down one column of rows and on to the next, which is also their order in the document (and Tab's).
    const order = await page.locator(`.pk-boxes[data-parent="c${duffel.row}"] .row.entry`).evaluateAll((rs) => rs.map((r) => { const b = r.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; }));
    for (let i = 1; i < order.length; i++) {
      const [x0, y0] = order[i - 1], [x1, y1] = order[i];
      expect(x1 > x0 || (x1 === x0 && y1 > y0), `row ${i} comes after row ${i - 1} on the screen`).toBe(true);
    }
    // A row is laid out by the width of its column of rows (two lines), not by the card's.
    const lines = await page.locator('.pk-comp[data-name="Main Compartment"] .row.entry').first().evaluate((r) => getComputedStyle(r).gridTemplateAreas);
    expect(lines).toContain('meta');

    // Ticking and typing do not move anything.
    const before = await columnsOf(page, duffel.row);
    const packed = pack.ref.statuses.find((s) => s.name === 'Packed');
    await page.locator('.pk-comp[data-name="Main Compartment"] .row.entry .item-name').nth(3).click();
    let done = saved(page);
    await page.keyboard.press(packed.shortcut);
    await done;
    const qty = page.locator('.pk-comp[data-name="Toiletries Pocket"] .row.entry .qty-input').first();
    await qty.fill('3');
    done = saved(page);
    await qty.press('Enter');
    await done;
    expect((await columnsOf(page, duffel.row)).map((c) => c.cards)).toEqual(before.map((c) => c.cards));

    // Two tracks: the long one in one, the short ones stacked in the other.
    await page.setViewportSize({ width: 1350, height: 1200 });
    await settled(page);
    cols = await columnsOf(page, duffel.row);
    expect(cols.map((c) => c.cards)).toEqual([shorts, ['Main Compartment']]);
    expect(Math.abs(cols[1].w - cols[0].w)).toBeLessThan(2);
    expect(cols[1].rowCols).toEqual([1]);
    // A phone: one column, in the document's order.
    await page.setViewportSize({ width: 600, height: 1000 });
    await settled(page);
    cols = await columnsOf(page, duffel.row);
    expect(cols.map((c) => c.cards)).toEqual([['Shoe Pocket', 'Toiletries Pocket', 'Main Compartment', 'Charger Pocket', 'Document Sleeve']]);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  } finally {
    await cleanup();
  }
});

test('on paper the screen\'s columns of rows give way to the print layout, the cards in reading order', async ({ page, request, pack, browserName }) => {
  const { list, duffel, cleanup } = await fiveCompartments(request, pack);
  try {
    await page.setViewportSize({ width: 2750, height: 1200 });
    await openList(page, list);
    await settled(page);
    const cardsInDocument = () => page.locator(`.pk-boxes[data-parent="c${duffel.row}"] > .pk-col > .pk-comp`).evaluateAll((cs) => cs.map((c) => c.dataset.name));
    const screen = await cardsInDocument();
    expect(screen).toEqual(['Shoe Pocket', 'Toiletries Pocket', 'Charger Pocket', 'Document Sleeve', 'Main Compartment']);
    // Just before printing the cards go back to reading order (so a wide column leaves no hole on paper), and after it back to the screen's columns.
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    expect(await cardsInDocument()).toEqual(['Shoe Pocket', 'Toiletries Pocket', 'Main Compartment', 'Charger Pocket', 'Document Sleeve']);
    await page.emulateMedia({ media: 'print' });
    // On paper the screen's columns of rows are not there: the list runs in CSS columns of its own.
    const main = page.locator('.pk-comp[data-name="Main Compartment"] > .pk-list');
    expect(await main.evaluate((l) => getComputedStyle(l).display)).toBe('block');
    expect(await main.locator('.pk-list-col').first().evaluate((c) => getComputedStyle(c).display)).toBe('contents');
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    expect(await cardsInDocument()).toEqual(screen);
    expect((await columnsOf(page, duffel.row)).map((c) => c.cards)).toEqual([screen.slice(0, 4), ['Main Compartment']]);
    if (browserName === 'chromium') {
      const pdf = await page.pdf({ format: 'A4' });
      expect(pdf.length).toBeGreaterThan(1000);
    }
  } finally {
    await cleanup();
  }
});

test('drag and drop works from a column of rows in a spanning card', async ({ page, request, pack }) => {
  const { list, duffel, comps, cleanup } = await fiveCompartments(request, pack);
  try {
    await page.setViewportSize({ width: 2750, height: 1400 });
    await openList(page, list);
    await settled(page);
    // The last row of the long compartment (in its fourth column of rows) onto the shoe pocket.
    const last = page.locator('.pk-comp[data-name="Main Compartment"] .pk-list-col').last().locator('.row.entry').last();
    const name = await last.getAttribute('data-name');
    await last.locator('.item-name').hover();
    await page.mouse.down();
    const to = await page.locator('.pk-comp[data-name="Shoe Pocket"] .pk-comp-head').boundingBox();
    await page.mouse.move(to.x + 20, to.y + 8, { steps: 8 });
    await expect(page.locator('.pk-comp[data-name="Shoe Pocket"]')).toHaveClass(/drop-target/);
    const done = saved(page);
    await page.mouse.up();
    await done;
    const moved = (await pack.fetch(list.id)).entry(name);
    expect(moved.compartment_id).toBe(comps['Shoe Pocket']);
    expect(moved.container_id).toBe(duffel.id);
    await expect(page.locator(`.pk-comp[data-name="Shoe Pocket"] .row.entry[data-name="${name}"]`)).toBeVisible();
  } finally {
    await cleanup();
  }
});

const option = (page, name) => page.locator('.popover .multi-opt.container', { has: page.locator(`span:text-is("${name}")`) });
const compartmentOption = (page, name, container = 'Suitcase, Large') => page.locator(`.popover .multi-opt.compartment[title="${container} › ${name}"]`);
const refRow = (page, name) => page.locator(`.ref-table .row[data-name="${name}"]`);
const placesBtn = (page, name) => refRow(page, name).locator('[data-col="places"] .places-btn');
const refSaved = (page, method = 'PATCH') => page.waitForResponse((r) => r.url().includes('/api/ref/') && r.request().method() === method);
const itemNow = async (page, id) => (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === id);

test('an item is stored in a compartment of a container, one per container; the list of places has no All', async ({ page, request, pack }) => {
  const camp = pack.ref.item_categories.find((c) => c.name === 'Camp').id;
  const suitcase = pack.itemId('Suitcase, Large');
  const main = pack.compartmentId('Suitcase, Large', 'Main'), mesh = pack.compartmentId('Suitcase, Large', 'Mesh Pocket');
  const kite = await pack.createRef('items', { name: `Kite ${uid()}`, item_category_id: camp });
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(kite.name);
  await placesBtn(page, kite.name).click();
  // None, but no All.
  await expect(page.locator('.popover .multi-actions button')).toHaveText(['None']);
  // The suitcase's compartments are offered under it.
  await expect(compartmentOption(page, 'Mesh Pocket')).toBeVisible();
  await expect(option(page, 'Suitcase, Large').locator('.cat-icon')).toBeVisible(); // its category's icon
  // A compartment ticked puts the item in the container too; another compartment of it takes its place.
  await compartmentOption(page, 'Mesh Pocket').locator('input').click();
  await expect(option(page, 'Suitcase, Large').locator('input')).toBeChecked();
  await compartmentOption(page, 'Main').locator('input').click();
  await expect(compartmentOption(page, 'Mesh Pocket').locator('input')).not.toBeChecked();
  await option(page, 'Hall Closet').locator('input').click();
  let done = refSaved(page);
  await page.keyboard.press('Escape');
  await done;
  await expect(placesBtn(page, kite.name)).toHaveText('Hall Closet, Suitcase, Large › Main');
  let now = await itemNow(page, kite.id);
  expect(now.places).toEqual([{ container_id: pack.itemId('Hall Closet'), compartment_id: null }, { container_id: suitcase, compartment_id: main }]);
  expect(now.stored_in).toEqual([pack.itemId('Hall Closet'), suitcase]);
  // The search finds a compartment by its name (with its container to say whose it is).
  await placesBtn(page, kite.name).click();
  await page.locator('.popover .multi-search').fill('mesh');
  await expect(page.locator('.popover .multi-opt')).toHaveCount(2);
  await expect(compartmentOption(page, 'Mesh Pocket')).toBeVisible();
  // Unticking the compartment leaves the item in the container; None clears everything.
  await page.locator('.popover .multi-search').fill('');
  await compartmentOption(page, 'Main').locator('input').click();
  await expect(option(page, 'Suitcase, Large').locator('input')).toBeChecked();
  done = refSaved(page);
  await page.keyboard.press('Escape');
  await done;
  await expect(placesBtn(page, kite.name)).toHaveText('Hall Closet, Suitcase, Large');
  await placesBtn(page, kite.name).click();
  await page.locator('.popover .multi-actions button', { hasText: 'None' }).click();
  done = refSaved(page);
  await page.keyboard.press('Escape');
  await done;
  await expect(placesBtn(page, kite.name)).toHaveText('Nowhere');

  // On a list the place reads "container › compartment".
  await request.patch(`/api/ref/items/${kite.id}`, { data: { places: [{ container_id: suitcase, compartment_id: mesh }] } });
  const list = await pack.list('Places in compartments', [['Car', null]]);
  await fill(request, list.id, [[kite.id, pack.itemId('Car')]]);
  await openList(page, list);
  await expect(row(page, kite.name).locator('.location')).toHaveText('Suitcase, Large › Mesh Pocket');
  // The filter finds it by the compartment's name.
  await page.locator('.filter-box').fill('mesh pocket');
  await expect(row(page, kite.name)).not.toHaveClass(/dim/);
  await request.delete(`/api/lists/${list.id}`);

  // A compartment renamed is shown by its new name; deleted, what was stored in it stays in the container.
  const tote = await pack.createRef('items', { name: `Tote ${uid()}`, item_category_id: camp, is_container: true });
  const pocket = await pack.createRef('compartments', { item_id: tote.id, name: 'Pocket' });
  await request.patch(`/api/ref/items/${kite.id}`, { data: { places: [{ container_id: tote.id, compartment_id: pocket.id }] } });
  await request.patch(`/api/ref/compartments/${pocket.id}`, { data: { name: 'Zip Pocket' } });
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(kite.name);
  await expect(placesBtn(page, kite.name)).toHaveText(`${tote.name} › Zip Pocket`);
  expect((await request.delete(`/api/ref/compartments/${pocket.id}`)).status()).toBe(204);
  now = await itemNow(page, kite.id);
  expect(now.places).toEqual([{ container_id: tote.id, compartment_id: null }]);
  await page.reload();
  await page.locator('.filter-box').fill(kite.name);
  await expect(placesBtn(page, kite.name)).toHaveText(tote.name);
  // The tote counts what is stored in it (in a compartment or not).
  await page.locator('.filter-box').fill(tote.name);
  await expect(refRow(page, tote.name).locator('[data-col="stored_count"]')).toHaveText('1 item');
});

/** A colour as the browser draws it, in sRGB [r, g, b] (0-255), via a canvas (which reads any CSS colour). */
const rgbOf = (locator, prop) => locator.evaluate((e, prop) => {
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = getComputedStyle(e)[prop];
  c.fillRect(0, 0, 1, 1);
  return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)];
}, prop);
const luminance = ([r, g, b]) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('a category carries an icon and a colour, shown before the names of its items', async ({ page, request, pack }) => {
  const category = await pack.createRef('item_categories', { name: `Gadgets ${uid()}` });
  const gizmo = await pack.createRef('items', { name: `Gizmo ${uid()}`, item_category_id: category.id });
  await page.goto('/#/library?section=item-categories');
  await page.locator('.filter-box').fill(category.name);
  const catRow = refRow(page, category.name);
  await expect(catRow.locator('.icon-pick-btn')).toHaveText('None');
  // The picker: suggestions, then a search; a click takes the icon.
  await catRow.locator('.icon-pick-btn').click();
  await expect(page.locator('.popover .icon-opt').first()).toBeVisible();
  await page.locator('.popover .icon-search').fill('umbrella');
  await expect(page.locator('.popover .icon-opt[data-icon="umbrella"]')).toBeVisible();
  expect(await page.locator('.popover .icon-opt').count()).toBeGreaterThan(3);
  let done = refSaved(page);
  await page.locator('.popover .icon-opt[data-icon="umbrella"]').click();
  await done;
  await expect(catRow.locator('.icon-pick-btn')).toHaveText('umbrella');
  await expect(catRow.locator('.icon-pick-btn svg path')).toHaveCount(1);
  // A colour from the palette (a yellow, the hardest to read on white).
  await catRow.locator('[data-col="color"] .swatch').click();
  done = refSaved(page);
  await page.locator('.popover .swatch-opt[title="#edc948"]').click();
  await done;
  let cat = (await (await request.get('/api/ref/item_categories')).json()).find((c) => c.id === category.id);
  expect(cat).toMatchObject({ icon: 'umbrella', color: '#edc948' });
  expect(cat.icon_path).toMatch(/^M/);
  // Enter in the search takes the first match.
  await catRow.locator('.icon-pick-btn').click();
  await page.locator('.popover .icon-search').fill('tent');
  await expect(page.locator('.popover .icon-opt').first()).toHaveAttribute('data-icon', 'tent');
  done = refSaved(page);
  await page.locator('.popover .icon-search').press('Enter');
  await done;
  await expect(catRow.locator('.icon-pick-btn')).toHaveText('tent');

  // In the library's items, before the name.
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(gizmo.name);
  await expect(refRow(page, gizmo.name).locator('.cat-icon-slot .cat-icon[data-icon="tent"]')).toBeVisible();
  // On a list, before the name, legible on its status-tinted row in the light theme and the dark one.
  const list = await pack.list('Icons', [['Car', null]]);
  await fill(request, list.id, [[gizmo.id, pack.itemId('Car')]]);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await openList(page, list);
    const glyph = row(page, gizmo.name).locator('.name > .cat-icon');
    await expect(glyph).toBeVisible();
    const ratio = contrast(await rgbOf(glyph, 'color'), await rgbOf(row(page, gizmo.name), 'backgroundColor'));
    expect(ratio, `${scheme}: the icon against its row`).toBeGreaterThanOrEqual(3);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  // On paper, a plain dark grey.
  await page.emulateMedia({ media: 'print' });
  expect(await rgbOf(row(page, gizmo.name).locator('.name > .cat-icon'), 'color')).toEqual([58, 63, 70]);
  await page.emulateMedia({ media: 'screen' });
  // A category that has neither shows nothing (as before); a colour alone is a dot.
  await request.patch(`/api/ref/item_categories/${category.id}`, { data: { icon: null } });
  await page.reload();
  await expect(row(page, gizmo.name).locator('.name > .cat-icon[data-icon=""]')).toBeVisible();
  await request.patch(`/api/ref/item_categories/${category.id}`, { data: { color: null } });
  await page.reload();
  await expect(row(page, gizmo.name)).toBeVisible();
  await expect(row(page, gizmo.name).locator('.cat-icon')).toHaveCount(0);
  await expect(row(page, 'Car').locator('.name > .cat-icon')).toHaveCount(0); // Vehicle: no icon, no colour
  cat = (await (await request.get('/api/ref/item_categories')).json()).find((c) => c.id === category.id);
  expect(cat).toMatchObject({ icon: null, color: null, icon_path: null });
  // Asked for an icon that is not in the set, the server refuses.
  const bad = await request.patch(`/api/ref/item_categories/${category.id}`, { data: { icon: 'no-such-icon-anywhere' } });
  expect(bad.status()).toBe(400);
  expect((await bad.json()).error).toContain('there is no icon');
  await request.delete(`/api/lists/${list.id}`);
  void box; void toast;
});
