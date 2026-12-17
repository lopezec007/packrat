// The Library as a hierarchy (static/js/library/hierarchy.js, pages/library.js):
// the Items section's other view, where everything is kept, drawn as a list
// is: containers as boxes holding what is stored in them, their compartments,
// and the items; with the Library's filter and sort, and a way back to an
// item's row in the table.
import { test, expect, uid, sideways } from './helpers.js';

/**
 * A corner of the library of its own:
 *   Shelf    container, stored nowhere
 *     Bin      container (a coloured category), compartments Lid and Main
 *       Main:    Banana (which is also on the Shelf itself)
 *       Pouch    container, holding Date
 *       Apple
 *     Banana, Elder
 *   Cherry   stored nowhere
 */
async function fixture(pack) {
  const p = `Hier ${uid()}`;
  const ka = await pack.createRef('item_categories', { name: `${p} Ka`, color: '#4e79a7' });
  const kb = await pack.createRef('item_categories', { name: `${p} Kb` });
  const item = (name, category, more = {}) => pack.createRef('items', { name: `${p} ${name}`, item_category_id: category.id, is_container: false, ...more });
  const shelf = await item('Shelf', kb, { is_container: true });
  const bin = await item('Bin', ka, { is_container: true, stored_in: [shelf.id] });
  const comp = {};
  for (const name of ['Lid', 'Main']) comp[name] = await pack.createRef('compartments', { item_id: bin.id, name });
  const pouch = await item('Pouch', kb, { is_container: true, stored_in: [bin.id] });
  await item('Apple', ka, { stored_in: [bin.id] });
  await item('Banana', kb, { places: [{ container_id: bin.id, compartment_id: comp.Main.id }, { container_id: shelf.id, compartment_id: null }] });
  await item('Cherry', kb);
  await item('Date', kb, { stored_in: [pouch.id] });
  await item('Elder', kb, { stored_in: [shelf.id] });
  return { p, n: (x) => `${p} ${x}` };
}

const tree = (page) => page.locator('.pack.lib');
/** A container's box in the hierarchy, by the item's name (the first, when it is stored in several places). */
const hbox = (page, name) => tree(page).locator(`.pk-box[data-name="${name}"]`).first();
/** The rows of an item in the hierarchy (one for each place it is stored in). */
const hrows = (page, name) => tree(page).locator(`.row.entry[data-name="${name}"]`);
/** The names of the rows directly in a box's own list of items, in order. */
const itemsOf = (box) => box.locator(':scope > .pk-body .pk-list:not(.pk-comp .pk-list):not(.pk-box .pk-box .pk-list) .row.entry').evaluateAll((els) => els.map((e) => e.dataset.name));
const settled = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));

test('the Library is shown as a hierarchy: containers as boxes holding what is stored in them', async ({ page, pack }) => {
  const { n } = await fixture(pack);
  await page.goto('/#/library');
  // The table is the view until the other is chosen.
  await expect(page.locator('.ref-table')).toBeVisible();
  await expect(tree(page)).toBeHidden();
  await expect(page.locator('#btn-view-table')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-expand-all')).toBeHidden();
  await page.locator('#btn-view-hierarchy').click();
  await expect(tree(page)).toBeVisible();
  await expect(page.locator('.ref-table')).toBeHidden();
  await expect(page.locator('#btn-view-hierarchy')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-expand-all')).toBeVisible();

  // The shelf stands at the top level, the bin inside it, and what is in the bin inside that.
  const shelf = hbox(page, n('Shelf')), bin = hbox(page, n('Bin')), pouch = hbox(page, n('Pouch'));
  await expect(shelf).toHaveAttribute('data-level', '0');
  await expect(shelf.locator(`.pk-box[data-name="${n('Bin')}"]`)).toHaveAttribute('data-level', '1');
  await expect(bin.locator(`.pk-box[data-name="${n('Pouch')}"]`)).toHaveAttribute('data-level', '2');
  await expect(pouch.locator(`.row.entry[data-name="${n('Date')}"]`)).toBeVisible();
  // The bin's compartments, in the order they were made: the empty one says so, the other holds the banana.
  expect(await bin.locator('.pk-comp').evaluateAll((els) => els.map((e) => `${e.dataset.name}${e.querySelector('.pk-comp-empty') ? ' (empty)' : ''}`))).toEqual(['Lid (empty)', 'Main']);
  await expect(bin.locator(`.pk-comp[data-name="Main"] .row.entry[data-name="${n('Banana')}"]`)).toBeVisible();
  // What is in no compartment: the pouch as a box, the apple in the bin's list, which comes after its boxes.
  expect(await itemsOf(bin)).toEqual([n('Apple')]);
  await expect(bin.locator(':scope > .pk-body > .pk-boxes > .pk-tail')).toHaveCount(1);
  // An item stored in two places is in both, each saying where else it is.
  await expect(hrows(page, n('Banana'))).toHaveCount(2);
  expect(await itemsOf(shelf)).toEqual([n('Banana'), n('Elder')]);
  await expect(shelf.locator(`:scope > .pk-body .pk-tail .row.entry[data-name="${n('Banana')}"] .also`)).toHaveText(`also in ${n('Bin')} › Main`);
  await expect(bin.locator(`.pk-comp .row.entry[data-name="${n('Banana')}"] .also`)).toHaveText(`also in ${n('Shelf')}`);
  await expect(hrows(page, n('Apple')).locator('.also')).toHaveCount(0);
  // What is stored nowhere is in a box of its own; a container stored nowhere is a box at the top level.
  await expect(tree(page).locator(`.pk-box.loose .row.entry[data-name="${n('Cherry')}"]`)).toBeVisible();
  await expect(tree(page).locator('.pk-box.loose .pk-loose-head')).toHaveText('Not stored anywhere');
  await expect(tree(page).locator(`.pk-box.loose .row.entry[data-name="${n('Shelf')}"]`)).toHaveCount(0);
  // A heading counts what is stored directly in the container, and says the category; a box takes its category's colour.
  await expect(hrows(page, n('Shelf')).locator('.inside-count')).toHaveText('3');
  await expect(hrows(page, n('Bin')).locator('.inside-count')).toHaveText('3');
  await expect(hrows(page, n('Bin')).locator('.category')).toHaveText(/Ka$/);
  expect(await bin.evaluate((e) => e.style.getPropertyValue('--c'))).toBe('#4e79a7');
  expect(await shelf.evaluate((e) => e.style.getPropertyValue('--c'))).toBe('');
  // The boxes are a list's: in columns that fill the width, nothing running off the side.
  await settled(page);
  expect(await tree(page).locator('.pk-boxes.top > .pk-col').count()).toBeGreaterThan(1);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // The view is remembered.
  await page.reload();
  await expect(tree(page)).toBeVisible();
  await expect(hbox(page, n('Bin'))).toBeVisible();
  await expect(page.locator('#btn-view-hierarchy')).toHaveAttribute('aria-pressed', 'true');
});

test('containers close and open in the hierarchy, and the state survives a reload', async ({ page, pack }) => {
  const { n } = await fixture(pack);
  await page.goto('/#/library');
  await page.locator('#btn-view-hierarchy').click();
  const apple = hrows(page, n('Apple'));
  await expect(apple).toBeVisible();
  // One container, by its caret.
  const caret = hrows(page, n('Bin')).locator('.caret');
  await expect(caret).toHaveAttribute('aria-expanded', 'true');
  await caret.click();
  await expect(apple).toHaveCount(0);
  await expect(hrows(page, n('Bin')).locator('.caret')).toHaveAttribute('aria-expanded', 'false');
  await expect(hbox(page, n('Bin'))).toHaveClass(/closed/);
  await expect(hrows(page, n('Elder'))).toBeVisible(); // the shelf around it is still open
  // From the keyboard: the caret keeps the focus when its box is drawn again, and Tab reaches a row's button.
  await hrows(page, n('Bin')).locator('.caret').focus();
  await page.keyboard.press('Enter');
  await expect(hrows(page, n('Apple'))).toBeVisible();
  await expect(hrows(page, n('Bin')).locator('.caret')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(hrows(page, n('Bin')).locator('.show-in-table')).toBeFocused();
  await hrows(page, n('Elder')).locator('.show-in-table').focus(); // (a row with nothing else to focus on)
  await expect(hrows(page, n('Elder')).locator('.show-in-table')).toBeFocused();
  await expect(hrows(page, n('Elder')).locator('.show-in-table')).toHaveCSS('opacity', '1');
  await hrows(page, n('Bin')).locator('.caret').click();
  await expect(hrows(page, n('Apple'))).toHaveCount(0);
  await page.reload();
  await expect(hbox(page, n('Bin'))).toBeVisible();
  await expect(hrows(page, n('Apple'))).toHaveCount(0);
  // All of them, from the title bar.
  await page.locator('#btn-expand-all').click();
  await expect(hrows(page, n('Apple'))).toBeVisible();
  await expect(hrows(page, n('Date'))).toBeVisible();
  await page.locator('#btn-collapse-all').click();
  await expect(hbox(page, n('Shelf'))).toHaveClass(/closed/);
  await expect(hrows(page, n('Bin'))).toHaveCount(0);
  await expect(hrows(page, n('Cherry'))).toBeVisible(); // what is in no container has nothing to close
  await page.locator('#btn-expand-all').click();
  await expect(hrows(page, n('Date'))).toBeVisible();
});

test('a compartment closes and opens in the hierarchy, and the state survives a reload', async ({ page, pack }) => {
  const { n } = await fixture(pack);
  await page.goto('/#/library');
  await page.locator('#btn-view-hierarchy').click();
  const bin = hbox(page, n('Bin'));
  const main = bin.locator('.pk-comp[data-name="Main"]'), lid = bin.locator('.pk-comp[data-name="Lid"]');
  const banana = main.locator(`.row.entry[data-name="${n('Banana')}"]`);
  await expect(banana).toBeVisible();
  // Only a compartment with something in it has a caret.
  await expect(lid.locator('.caret')).toHaveCount(0);
  await expect(main.locator('.pk-comp-head .caret')).toHaveAttribute('aria-expanded', 'true');
  await main.locator('.pk-comp-head .caret').click();
  await expect(banana).toHaveCount(0);
  await expect(main).toHaveClass(/closed/);
  // Closed, its heading counts what is stored directly in it.
  await expect(main.locator('.pk-comp-head .inside-count')).toHaveText('1');
  await expect(main.locator('.pk-comp-head .inside')).toHaveAttribute('title', new RegExp(`^1 item stored directly in Main of ${n('Bin')}\\.$`));
  await expect(hrows(page, n('Apple'))).toBeVisible(); // the rest of the bin is as it was
  await page.reload();
  await expect(hrows(page, n('Apple'))).toBeVisible();
  await expect(banana).toHaveCount(0);
  // From the keyboard, the caret keeps the focus.
  await main.locator('.pk-comp-head .caret').focus();
  await page.keyboard.press('Enter');
  await expect(banana).toBeVisible();
  await expect(main.locator('.pk-comp-head .caret')).toBeFocused();
  // Expand all opens the compartments too; a filter shows every match whatever is closed.
  await main.locator('.pk-comp-name').dblclick();
  await expect(banana).toHaveCount(0);
  await page.locator('.filter-box').fill(n('Banana'));
  await expect(banana).toBeVisible();
  await expect(main.locator('.pk-comp-head .caret')).toBeDisabled();
  await page.locator('.filter-box').fill('');
  await expect(banana).toHaveCount(0);
  await page.locator('#btn-expand-all').click();
  await expect(banana).toBeVisible();
});

test('the hierarchy follows the Library\'s filter and sort, and leads back to the table', async ({ page, pack }) => {
  const { p, n } = await fixture(pack);
  await page.goto('/#/library');
  await page.locator('#btn-view-hierarchy').click();
  const shelf = hbox(page, n('Shelf'));
  // By name; the containers among what shares a place come first.
  expect(await itemsOf(shelf)).toEqual([n('Banana'), n('Elder')]);
  // The Sort menu: by name, the other way round. What shares a place is sorted among itself.
  await page.locator('#btn-sort').click();
  await page.locator('.sort-add').selectOption('name');
  await page.locator('.sort-item[data-sort-key="name"] .sort-dir').click();
  await page.keyboard.press('Escape');
  expect(await itemsOf(shelf)).toEqual([n('Elder'), n('Banana')]);
  await expect(shelf.locator(':scope > .pk-body > .pk-boxes .pk-box').first()).toHaveAttribute('data-name', n('Bin'));
  // The table is in the same order.
  await page.locator('#btn-view-table').click();
  await page.locator('.filter-box').fill(p);
  const shown = await page.locator('.ref-table .row[data-id]').evaluateAll((els) => els.filter((e) => !e.hidden).map((e) => e.dataset.name));
  expect(shown).toEqual(['Shelf', 'Pouch', 'Elder', 'Date', 'Cherry', 'Bin', 'Banana', 'Apple'].map(n));

  // The filter: what matches, and the containers it is in (dimmed); everything else goes.
  await page.locator('#btn-view-hierarchy').click();
  await page.locator('.filter-box').fill(`${p} apple`);
  await expect(hrows(page, n('Apple'))).toBeVisible();
  await expect(hrows(page, n('Apple'))).not.toHaveClass(/dim/);
  await expect(hrows(page, n('Bin'))).toHaveClass(/dim/);
  await expect(hrows(page, n('Shelf'))).toHaveClass(/dim/);
  for (const gone of ['Banana', 'Cherry', 'Date', 'Elder', 'Pouch']) await expect(hrows(page, n(gone))).toHaveCount(0);
  await expect(hbox(page, n('Bin')).locator('.pk-comp')).toHaveCount(0); // no compartment has a match in it
  await expect(tree(page).locator('.row.entry')).toHaveCount(3);
  // Every match is in view while the filter is on: nothing closes.
  await expect(page.locator('#btn-collapse-all')).toBeDisabled();
  await expect(hrows(page, n('Bin')).locator('.caret')).toBeDisabled();
  await page.locator('.filter-box').fill(`${p} nothing like it`);
  await expect(tree(page).locator('.list-empty')).toHaveText('No items match the filter.');
  await page.locator('.filter-box').fill(`${p} main`); // a compartment's name finds its container
  await expect(hrows(page, n('Bin'))).not.toHaveClass(/dim/);

  // A row's button shows the item in the table, where it is changed: its row in view, its name in focus.
  await page.locator('.filter-box').fill('');
  await hrows(page, n('Date')).hover();
  await hrows(page, n('Date')).locator('.show-in-table').click();
  await expect(page.locator('.ref-table')).toBeVisible();
  await expect(tree(page)).toBeHidden();
  const row = page.locator(`.ref-table .row[data-name="${n('Date')}"]`);
  await expect(row).toBeInViewport();
  await expect(row.locator('[data-col="name"] input')).toBeFocused();
  // Even when the table's filter would hide it: the filter goes.
  await page.locator('#btn-view-hierarchy').click();
  await page.locator('.filter-box').fill(`${p} main`);
  await hrows(page, n('Banana')).first().hover();
  await hrows(page, n('Banana')).first().locator('.show-in-table').click();
  await expect(page.locator(`.ref-table .row[data-name="${n('Banana')}"] [data-col="name"] input`)).toBeFocused();
  // Adding an item from the hierarchy happens in the table.
  await page.locator('#btn-view-hierarchy').click();
  await page.locator('#btn-add').click();
  await expect(page.locator('.ref-table .row.new')).toBeVisible();
  await expect(tree(page)).toBeHidden();
  // The Categories section has no hierarchy.
  await page.goto('/#/library?section=item-categories');
  await expect(page.locator('.ref-table')).toBeVisible();
  await expect(page.locator('#btn-view-hierarchy')).toHaveCount(0);
});
