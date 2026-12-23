// The Library and Settings pages (static/js/pages/library.js, settings.js,
// refedit.js, places.js): the items, their categories and where they are
// stored (other items: containers), and the statuses with their colours and
// keys.
import { test, expect, uid, openList, row, saved, toast } from './helpers.js';

const refRow = (page, name) => page.locator(`.ref-table .row[data-name="${name}"]`);
const field = (rowLocator, col) => rowLocator.locator(`[data-col="${col}"]`).locator('input, select').first();
const draft = (page) => page.locator('.ref-table .row.new');
const refSaved = (page, method = 'PATCH') => page.waitForResponse((r) => r.url().includes('/api/ref/') && r.request().method() === method);
/** A row's "Stored in" button (a multi-select of the containers). */
const places = (rowLocator) => rowLocator.locator('[data-col="places"] .places-btn');
/** Open a "Stored in" list, tick or untick the places named, and close it (which is when a saved row saves). */
async function pick(page, button, names) {
  await button.click();
  const panel = page.locator('.popover .multi-panel');
  for (const name of names) await panel.locator('.multi-opt', { has: page.locator(`span:text-is("${name}")`) }).locator('input').click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
}

test('the library lists the items; sections are deep-linkable', async ({ page }) => {
  await page.goto('/#/library');
  await expect(page.locator('.nav a[aria-current="page"]')).toHaveText('Library');
  await expect(page.locator('.settings-nav a[aria-current="page"]')).toContainText('Items');
  // The first section's button is whole: nothing lies over its top edge.
  const top = await page.locator('.settings-nav a').first().evaluate((a) => {
    const r = a.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + 1) === a || a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 1));
  });
  expect(top).toBe(true);
  await expect(refRow(page, 'Blue Backpack')).toBeVisible();
  await expect(field(refRow(page, 'Blue Backpack'), 'is_container')).toBeChecked();
  await expect(field(refRow(page, 'Blue Backpack'), 'item_category_id').locator('option:checked')).toHaveText('Bags');
  await expect(refRow(page, 'Blue Backpack').locator('[data-col="list_count"]')).toContainText(/\d+ lists?/);
  // The filter looks at the category and the storage location too.
  await page.locator('.filter-box').fill('bathroom');
  await expect(refRow(page, 'Toothbrush')).toBeVisible();
  await expect(refRow(page, 'Blue Backpack')).toBeHidden();
  // The places are items (containers), with what is stored in them counted; there is no table of their own.
  await page.locator('.filter-box').fill('');
  await expect(places(refRow(page, 'Socks'))).toHaveText('Bedroom Dresser');
  await expect(places(refRow(page, 'Headlamp'))).toHaveText('Bottom Desk Drawer, Camp Bin');
  await expect(places(refRow(page, 'Garage'))).toHaveText('Nowhere');
  await expect(refRow(page, 'Garage').locator('[data-col="stored_count"]')).toHaveText('2 items');
  await expect(page.locator('.settings-nav a')).toHaveCount(2);
  await page.goto('/#/library?section=storage-locations');
  await expect(page.locator('.settings-body h2')).toHaveText('Items');
  await expect(refRow(page, 'Hall Closet')).toBeVisible();
  await page.locator('.settings-nav a', { hasText: 'Categories' }).click();
  await expect(refRow(page, 'Clothing').locator('[data-col="item_count"]')).toContainText('items');
});

test('an item is added, edited in place and deleted; names are unique', async ({ page, pack }) => {
  const name = `Kite ${uid()}`;
  const category = `Toys ${uid()}`;
  await page.goto('/#/library');
  await page.locator('#btn-add').click();
  await field(draft(page), 'name').fill(name);
  // A category made on the spot from the end of the list.
  await field(draft(page), 'item_category_id').selectOption({ label: 'New category…' });
  await page.locator('.modal input[type="text"]').fill(category);
  await page.locator('.modal button.primary').click();
  await expect(field(draft(page), 'item_category_id').locator('option:checked')).toHaveText(category);
  await pick(page, places(draft(page)), ['Hall Closet']);
  await expect(places(draft(page))).toHaveText('Hall Closet');
  let done = refSaved(page, 'POST');
  await field(draft(page), 'name').press('Enter');
  await done;
  const item = await pack.track('items', name);
  await pack.track('item_categories', category);
  expect(item).toMatchObject({ name, is_container: false, list_count: 0, stored_in: [pack.itemId('Hall Closet')] });
  await expect(refRow(page, name)).toBeVisible();

  // Every field is a live control.
  done = refSaved(page);
  await field(refRow(page, name), 'is_container').check();
  await done;
  // Two places, then the other one alone: each close of the list is one save.
  done = refSaved(page);
  await pick(page, places(refRow(page, name)), ['Garage Shelf A']);
  await done;
  await expect(places(refRow(page, name))).toHaveText('Garage Shelf A, Hall Closet');
  done = refSaved(page);
  await pick(page, places(refRow(page, name)), ['Hall Closet']);
  await done;
  await expect(places(refRow(page, name))).toHaveText('Garage Shelf A');
  const renamed = `${name} II`;
  done = refSaved(page);
  await field(refRow(page, name), 'name').fill(renamed);
  await field(refRow(page, name), 'name').press('Enter');
  await done;
  const now = (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === item.id);
  expect(now).toMatchObject({ name: renamed, is_container: true, stored_in: [pack.itemId('Garage Shelf A')] });

  // A name another item has is refused and put back.
  await field(refRow(page, renamed), 'name').fill('Comb');
  await field(refRow(page, renamed), 'name').press('Enter');
  await expect(toast(page)).toContainText('already an item with that name');
  await expect(field(refRow(page, renamed), 'name')).toHaveValue(renamed);

  page.once('dialog', (d) => d.accept());
  done = refSaved(page, 'DELETE');
  await refRow(page, renamed).locator('button.delete').click();
  await done;
  await expect(refRow(page, renamed)).toHaveCount(0);
});

test('an item on a list cannot be deleted, and a container holding things cannot stop being one', async ({ page, pack }) => {
  const list = await pack.list('Guard', [['Camp Bin', null], ['Headlamp', 'Camp Bin']]);
  await page.goto('/#/library');
  page.once('dialog', (d) => d.accept());
  await refRow(page, 'Headlamp').locator('button.delete').click();
  await expect(toast(page)).toContainText('is on a list');
  await expect(refRow(page, 'Headlamp')).toBeVisible();

  await field(refRow(page, 'Camp Bin'), 'is_container').uncheck();
  await expect(toast(page)).toContainText('holds other items');
  await expect(field(refRow(page, 'Camp Bin'), 'is_container')).toBeChecked();
  expect(list.id).toBeGreaterThan(0);
});

test('a status is added with a colour and a key, and the key then works on a list', async ({ page, pack }) => {
  const name = `Staged ${uid()}`;
  const list = await pack.list('Status', [['Sun Hat', null]]);
  await page.goto('/#/settings');
  await expect(refRow(page, 'In Storage Location').locator('.chip')).toHaveText('default');
  await page.locator('#btn-add').click();
  await field(draft(page), 'name').fill(name);
  // A key another status has is refused.
  await field(draft(page), 'shortcut').fill('P');
  await draft(page).locator('button.save').click();
  await expect(toast(page)).toContainText('already uses that shortcut key');
  await field(draft(page), 'shortcut').fill('G');
  await draft(page).locator('[data-col="color"] .swatch').click();
  await page.locator('.swatch-pop .swatch-opt[title="#f28e2b"]').click();
  let done = refSaved(page, 'POST');
  await draft(page).locator('button.save').click();
  await done;
  const status = await pack.track('statuses', name);
  expect(status).toMatchObject({ name, color: '#f28e2b', shortcut: 'g' }); // stored in lower case

  // On a list: the legend shows it with its key, and the key assigns it.
  await openList(page, list);
  await expect(page.locator('.legend-row .status-chip', { hasText: name }).locator('.key-cap')).toHaveText('g');
  await row(page, 'Sun Hat').locator('.item-name').click();
  done = saved(page);
  await page.keyboard.press('g');
  await done;
  await expect(row(page, 'Sun Hat').locator('.status-chip')).toHaveText(name);
  await expect(row(page, 'Sun Hat').locator('.status-chip')).toHaveCSS('background-color', 'rgb(242, 142, 43)');

  // In use, it cannot be deleted; its key can be changed.
  await page.goto('/#/settings');
  page.once('dialog', (d) => d.accept());
  await refRow(page, name).locator('button.delete').click();
  await expect(toast(page)).toContainText('in use on a list');
  done = refSaved(page);
  await field(refRow(page, name), 'shortcut').fill('7');
  await field(refRow(page, name), 'shortcut').press('Enter');
  await done;
  await openList(page, list);
  await row(page, 'Sun Hat').locator('.item-name').click();
  done = saved(page);
  await page.keyboard.press('p');
  await done;
  done = saved(page);
  await page.keyboard.press('7');
  await done;
  expect((await pack.fetch(list.id)).entry('Sun Hat').status).toBe(name);
});

test('Enter saves a new item and opens the next one, empty: no category or place is carried over', async ({ page, pack }) => {
  const a = `Tarp ${uid()}`, b = `Tarp pegs ${uid()}`, c = `Tarp line ${uid()}`;
  await page.goto('/#/library');
  await page.locator('#btn-add').click();
  await field(draft(page), 'name').fill(a);
  await field(draft(page), 'item_category_id').selectOption({ label: 'Camp' });
  await pick(page, places(draft(page)), ['Garage Shelf B']);
  let done = refSaved(page, 'POST');
  await field(draft(page), 'name').press('Enter');
  await done;
  await pack.track('items', a);
  // The item is in the table, and a new row is waiting with the cursor in its name.
  await expect(refRow(page, a)).toBeVisible();
  await expect(draft(page)).toHaveCount(1);
  await expect(field(draft(page), 'name')).toBeFocused();
  await expect(field(draft(page), 'name')).toHaveValue('');
  // Nothing of the last one is in it: the category and the place are for each item to be given.
  await expect(field(draft(page), 'item_category_id').locator('option:checked')).toHaveText('Category…');
  await expect(places(draft(page))).toHaveText('Nowhere');
  await expect(field(draft(page), 'is_container')).not.toBeChecked();
  // A name alone is not enough, then: the category is asked for.
  await page.keyboard.type(b);
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('Category is required');
  await expect(refRow(page, b)).toHaveCount(0);
  await field(draft(page), 'item_category_id').selectOption({ label: 'Clothing' });
  done = refSaved(page, 'POST');
  await field(draft(page), 'name').press('Enter');
  await done;
  await pack.track('items', b);
  await expect(draft(page)).toHaveCount(1);
  await expect(field(draft(page), 'name')).toBeFocused();
  // Escape on the waiting row ends the run.
  await page.keyboard.press('Escape');
  await expect(draft(page)).toHaveCount(0);
  const items = await (await page.request.get('/api/ref/items')).json();
  const camp = pack.ref.item_categories.find((x) => x.name === 'Camp').id, shelf = pack.itemId('Garage Shelf B');
  expect(items.find((i) => i.name === a)).toMatchObject({ item_category_id: camp, stored_in: [shelf] });
  expect(items.find((i) => i.name === b)).toMatchObject({ item_category_id: pack.ref.item_categories.find((x) => x.name === 'Clothing').id, stored_in: [] });
  // The tick button saves just the one.
  await page.locator('#btn-add').click();
  await field(draft(page), 'name').fill(c);
  await field(draft(page), 'item_category_id').selectOption({ label: 'Camp' });
  await pick(page, places(draft(page)), ['Hall Closet']);
  done = refSaved(page, 'POST');
  await draft(page).locator('button.save').click();
  await done;
  await pack.track('items', c);
  await expect(refRow(page, c)).toBeVisible();
  await expect(draft(page)).toHaveCount(0);
});

test('a container’s compartments are cut short only when their cell is too narrow for them', async ({ page }) => {
  await page.goto('/#/library');
  // (scrollWidth > clientWidth: the text is cut, with an ellipsis.)
  const cut = (name) => refRow(page, name).locator('.compartments-btn').evaluate((b) => b.scrollWidth > b.clientWidth);
  // At the default 1500px there is room for the Daypack's three, and for two and for "Add…" whatever the window.
  await expect(refRow(page, 'Daypack').locator('.compartments-btn')).toHaveText('Main, Front Pocket, Side Pocket');
  expect(await cut('Daypack')).toBe(false);
  expect(await cut('Suitcase, Large')).toBe(false);
  expect(await cut('Blue Backpack')).toBe(false);
  // The button lies wholly inside its cell, its text in line with the header's label.
  const [btn, cell, head] = await Promise.all([
    refRow(page, 'Suitcase, Large').locator('.compartments-btn').boundingBox(),
    refRow(page, 'Suitcase, Large').locator('[data-col="compartments"]').boundingBox(),
    page.locator('.ref-table .row.header [data-col="compartments"]').boundingBox(),
  ]);
  expect(btn.x).toBeGreaterThanOrEqual(cell.x);
  expect(Math.abs(btn.x + 5 - (head.x + 8))).toBeLessThanOrEqual(1.5); // (the button's border and padding: 5px; the header's padding: 8px)
  // In a narrow window the Daypack's are cut short, with an ellipsis.
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect.poll(() => cut('Daypack')).toBe(true);
  await expect(refRow(page, 'Daypack').locator('.compartments-btn')).toHaveCSS('text-overflow', 'ellipsis');
  expect(await cut('Suitcase, Large')).toBe(false);
});

test('an item’s “n lists” opens the lists it is on, each a link to the list', async ({ page, pack }) => {
  const cat = pack.ref.item_categories[0].id;
  const item = await pack.createRef('items', { name: `Whistle ${uid()}`, item_category_id: cat });
  const loose = await pack.createRef('items', { name: `Unpacked ${uid()}`, item_category_id: cat });
  const post = async (list, data) => expect((await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: item.id, ...data } })).status()).toBe(201);
  const trip = await pack.list('Zz On Trip', [['Daypack', null]]);
  await post(trip, {});
  await post(trip, { container_id: pack.itemId('Daypack'), notes: 'spare' });
  const hike = await pack.list('Aa On Hike');
  await post(hike, {});
  const tpl = await pack.list('On Tpl');
  expect((await page.request.patch(`/api/lists/${tpl.id}`, { data: { list_category_id: pack.ref.list_categories.find((c) => c.name === 'Template').id } })).status()).toBe(200);
  await post(tpl, {});

  await page.goto('/#/library');
  const cell = refRow(page, item.name).locator('[data-col="list_count"]');
  await expect(cell).toHaveText('3 lists');
  // An item on no list has nothing to open.
  await expect(refRow(page, loose.name).locator('[data-col="list_count"] button')).toHaveCount(0);

  await cell.locator('button').click();
  const panel = page.locator('.popover .item-lists');
  await expect(panel).toContainText(`${item.name} is on 3 lists`);
  // The lists by name; one in a category says which, and one with several entries of the item says so.
  await expect(panel.locator('a')).toHaveText([hike.name, new RegExp(`^${tpl.name}\\s*Template$`), new RegExp(`^${trip.name}\\s*2 entries$`)]);
  await expect(panel.locator('.menu-note')).toHaveText([/is on 3 lists/]);
  await expect(panel.locator('a').nth(2)).toHaveAttribute('href', `#/list?id=${trip.id}`);
  // Escape closes it without going anywhere.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/#\/library/);

  // A click on a list goes to it.
  await cell.locator('button').click();
  await panel.locator('a', { hasText: trip.name }).click();
  await expect(page).toHaveURL(new RegExp(`#/list\\?id=${trip.id}$`));
  await expect(page.locator('.list-switch')).toHaveValue(String(trip.id));
  await expect(page.locator(`.pack .row.entry[data-name="${item.name}"]`)).toHaveCount(2);
  await expect(page.locator('.popover')).toHaveCount(0);
});

test('an item’s warning is typed in its row, and its comments behind the “i” among the row’s buttons', async ({ page, pack }) => {
  const item = await pack.createRef('items', { name: `Flare ${uid()}`, item_category_id: pack.ref.item_categories[0].id });
  const fresh = async () => (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === item.id);
  await page.goto('/#/library');
  const r = refRow(page, item.name);
  const warn = field(r, 'warnings');
  await expect(warn).toHaveValue('');
  let done = refSaved(page);
  await warn.fill('Prohibited in carry-on baggage');
  await warn.press('Enter');
  await done;
  expect(await fresh()).toMatchObject({ warnings: 'Prohibited in carry-on baggage', comments: null });
  // Written in red, as a list draws the item; and the filter finds the item by it.
  const rgb = (await warn.evaluate((e) => getComputedStyle(e).color)).match(/\d+/g).map(Number);
  expect(rgb[0]).toBeGreaterThan(200);
  expect(rgb[1]).toBeLessThan(110);
  await page.locator('.filter-box').fill('carry-on');
  await expect(r).toBeVisible();
  await page.locator('.filter-box').fill('');
  // The comments: the "i" is faint until there are some, and opens a box of as many lines as it takes.
  const btn = r.locator('.comments-btn');
  await expect(btn).not.toHaveClass(/has/);
  await expect(btn).toHaveAttribute('title', `Add comments on ${item.name}`);
  await btn.click();
  const dialog = page.locator('.modal.item-comments');
  await expect(dialog.locator('textarea')).toBeFocused();
  await dialog.locator('textarea').fill('Two in the box.\nThey expire in 2029.');
  done = refSaved(page);
  await dialog.locator('button.primary').click();
  expect((await done).request().postDataJSON()).toEqual({ comments: 'Two in the box.\nThey expire in 2029.' });
  await expect(dialog).toHaveCount(0);
  await expect(btn).toHaveClass(/has/);
  await expect(btn).toHaveAttribute('title', /^Comments: Two in the box\.\nThey expire in 2029\./);
  expect(await fresh()).toMatchObject({ warnings: 'Prohibited in carry-on baggage', comments: 'Two in the box.\nThey expire in 2029.' });
  // Cancel changes nothing; emptied and saved, the comments are gone.
  await btn.click();
  await dialog.locator('textarea').fill('Something else');
  await dialog.locator('button', { hasText: 'Cancel' }).click();
  await expect(btn).toHaveAttribute('title', /Two in the box/);
  await btn.click();
  await dialog.locator('textarea').fill('  ');
  done = refSaved(page);
  await dialog.locator('button.primary').click();
  await done;
  await expect(btn).not.toHaveClass(/has/);
  // In the hierarchy the item is red too, with its warning sign.
  await page.locator('.filter-box').fill(item.name);
  await page.locator('#btn-view-hierarchy').click();
  const h = page.locator(`.pack.lib .row.entry[data-name="${item.name}"]`);
  await expect(h).toHaveClass(/has-warning/);
  await expect(h.locator('.item-mark.warning')).toHaveAttribute('title', 'Warning: Prohibited in carry-on baggage');
  await page.locator('#btn-view-table').click();
  // The warning emptied: the item has none.
  done = refSaved(page);
  await field(refRow(page, item.name), 'warnings').fill('');
  await field(refRow(page, item.name), 'warnings').press('Enter');
  await done;
  expect(await fresh()).toMatchObject({ warnings: null, comments: null });
});

test('an item looked for with the filter and not found is added under the name typed there', async ({ page, pack }) => {
  const name = `Monocular ${uid()}`;
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(`  ${name} `);
  await expect(page.locator('.ref-table > .empty')).toHaveText('No rows match the filter.');
  await page.locator('#btn-add').click();
  await expect(field(draft(page), 'name')).toHaveValue(name);
  await expect(field(draft(page), 'name')).toBeFocused();
  await field(draft(page), 'item_category_id').selectOption({ label: 'Camp' });
  const done = refSaved(page, 'POST');
  await draft(page).locator('button.save').click();
  await done;
  await pack.track('items', name);
  // The filter stays as typed, and the new item is in view.
  await expect(refRow(page, name)).toBeVisible();
  await expect(page.locator('.filter-box')).toHaveValue(`  ${name} `);
  // Now that there is such an item, the next one starts without a name; so it does without a filter.
  await page.locator('#btn-add').click();
  await expect(field(draft(page), 'name')).toHaveValue('');
  await page.keyboard.press('Escape');
  await page.locator('.filter-box').fill('');
  await page.locator('#btn-add').click();
  await expect(field(draft(page), 'name')).toHaveValue('');
  // A new row that is open already takes the name, unless it has one.
  await page.locator('.filter-box').fill(`${name} case`);
  await page.locator('#btn-add').click();
  await expect(draft(page)).toHaveCount(1);
  await expect(field(draft(page), 'name')).toHaveValue(`${name} case`);
  await page.locator('.filter-box').fill(`${name} strap`);
  await page.locator('#btn-add').click();
  await expect(field(draft(page), 'name')).toHaveValue(`${name} case`);
  await page.keyboard.press('Escape');
  await expect(draft(page)).toHaveCount(0);
  // From the hierarchy it is the same, in the table.
  await page.locator('#btn-view-hierarchy').click();
  await page.locator('#btn-add').click();
  await expect(field(draft(page), 'name')).toHaveValue(`${name} strap`);
});

test('the sections are a rail of icons, what a section is for is under the “i”, and the table fits a 1440px page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/library');
  await page.locator('.live-table .row[data-id]').first().waitFor();
  // The rail: an icon each, named for the pointer and for a screen reader, and narrow.
  const nav = page.locator('.settings-nav');
  await expect(nav.locator('a')).toHaveCount(2);
  await expect(nav.locator('a svg')).toHaveCount(2);
  await expect(nav.getByRole('link', { name: 'Items' })).toHaveAttribute('title', /^Items \(\d+\)$/);
  expect((await nav.boundingBox()).width).toBeLessThan(50);
  // Nothing runs off the right edge: the page does not scroll sideways.
  expect(await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth - m.clientWidth; })).toBeLessThanOrEqual(0);
  expect(await page.locator('.live-table').evaluate((t) => t.getBoundingClientRect().right)).toBeLessThanOrEqual(1440);
  // What the section is for is not written on the page, but said by the "i": to the pointer, and to the keys.
  await expect(page.locator('.settings-body .hint')).toHaveCount(0);
  await expect(page.locator('.about-tip')).toHaveCount(0);
  await page.locator('#btn-about').hover();
  await expect(page.locator('.about-tip')).toContainText('Everything you own that might go on a list');
  await page.mouse.move(700, 600);
  await expect(page.locator('.about-tip')).toHaveCount(0);
  await page.locator('#btn-about').focus();
  await expect(page.locator('.about-tip')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.about-tip')).toHaveCount(0);
  // It follows the view and the section.
  await page.locator('#btn-view-hierarchy').click();
  await page.locator('#btn-about').hover();
  await expect(page.locator('.about-tip')).toContainText('Where everything is kept');
  await page.locator('#btn-view-table').click();
  await nav.getByRole('link', { name: 'Categories' }).click();
  await expect(page.locator('.settings-body h2')).toHaveText('Categories');
  await page.locator('#btn-about').hover();
  await expect(page.locator('.about-tip')).toContainText('What kind of thing an item is');
});
