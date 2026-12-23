// Sorting the Library's tables (static/js/pages/library.js, list/sort.js):
// the column headers and the Sort menu, as in the planner, remembered per
// section in the browser.
import { test, expect, uid } from './helpers.js';

const header = (page, col) => page.locator(`.ref-table .row.header [data-col="${col}"]`);
/** The rows in view, by name, in the order shown (the filter keeps to the ones a test made). */
const shown = (page) => page.locator('.ref-table .row[data-id]').evaluateAll((els) => els.filter((e) => !e.hidden).map((e) => e.dataset.name));
const sortKeys = (page) => page.locator('.sort-item').evaluateAll((els) => els.map((e) => `${e.dataset.sortKey} ${e.querySelector('.sort-dir').textContent}`));
/** What a header shows: its arrow and its place in the order ('' when it is not sorted). */
const arrow = (page, col) => header(page, col).evaluate((c) => [c.querySelector('.sort-glyph')?.textContent ?? '', c.querySelector('.sort-index')?.textContent ?? ''].join(''));

/**
 * Four items of two categories of their own, named so a test can keep to
 * them with the filter:
 *   Alpha    container, category Kb, compartments Main and Lid
 *   Bravo    category Ka, stored in Charlie
 *   Charlie  container, category Kb, no compartments
 *   Delta    category Kb, stored in Charlie and Alpha
 * Stored here: Charlie 2, Alpha 1.
 */
async function fixture(pack) {
  const p = `Zort ${uid()}`;
  const ka = await pack.createRef('item_categories', { name: `${p} Ka`, color: '#4e79a7' });
  const kb = await pack.createRef('item_categories', { name: `${p} Kb` });
  const item = (name, category, more = {}) => pack.createRef('items', { name: `${p} ${name}`, item_category_id: category.id, stored_in: [], is_container: false, ...more });
  const alpha = await item('Alpha', kb, { is_container: true });
  const charlie = await item('Charlie', kb, { is_container: true });
  await item('Bravo', ka, { stored_in: [charlie.id] });
  await item('Delta', kb, { stored_in: [charlie.id, alpha.id] });
  for (const name of ['Main', 'Lid']) await pack.createRef('compartments', { item_id: alpha.id, name });
  return { p, names: (...xs) => xs.map((x) => `${p} ${x}`) };
}

test('clicking headers sorts by them in turn: add, flip, remove; several show their place', async ({ page, pack }) => {
  const { p, names } = await fixture(pack);
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(p);
  // The plain order is by name; the headers say how they sort.
  expect(await shown(page)).toEqual(names('Alpha', 'Bravo', 'Charlie', 'Delta'));
  await expect(header(page, 'is_container')).toHaveAttribute('aria-sort', 'none');
  await expect(header(page, 'is_container')).toHaveAttribute('tabindex', '0');
  await expect(header(page, 'is_container')).toHaveAttribute('title', /Sort by Container, ascending first$/);
  await expect(header(page, 'stored_count')).toHaveAttribute('title', /^How many items are stored in this one\. Sort by Stored here, descending first$/);

  // First click: the column in its default direction (containers first).
  await header(page, 'is_container').click();
  expect(await shown(page)).toEqual(names('Alpha', 'Charlie', 'Bravo', 'Delta'));
  await expect(header(page, 'is_container')).toHaveAttribute('aria-sort', 'ascending');
  expect(await arrow(page, 'is_container')).toBe('↑'); // one column: no place badge
  await expect(page.locator('#sort-badge')).toHaveText('1');

  // A second header joins the sort after it: a count starts with the most.
  await expect(header(page, 'stored_count')).toHaveAttribute('title', /after the current sort columns/);
  await header(page, 'stored_count').click();
  expect(await shown(page)).toEqual(names('Charlie', 'Alpha', 'Bravo', 'Delta'));
  expect(await arrow(page, 'is_container')).toBe('↑1');
  expect(await arrow(page, 'stored_count')).toBe('↓2');
  await expect(header(page, 'stored_count')).toHaveAttribute('aria-sort', 'descending');
  await expect(page.locator('#sort-badge')).toHaveText('2');

  // Second click on the first: turned round, still first.
  await expect(header(page, 'is_container')).toHaveAttribute('title', /Sorted by Container ascending: click for descending/);
  await header(page, 'is_container').click();
  expect(await shown(page)).toEqual(names('Bravo', 'Delta', 'Charlie', 'Alpha'));
  expect(await arrow(page, 'is_container')).toBe('↓1');
  // Third click: gone; the other one alone is left, without a place badge.
  await expect(header(page, 'is_container')).toHaveAttribute('title', /click to stop sorting by it/);
  await header(page, 'is_container').click();
  expect(await shown(page)).toEqual(names('Charlie', 'Alpha', 'Bravo', 'Delta'));
  expect(await arrow(page, 'is_container')).toBe('');
  expect(await arrow(page, 'stored_count')).toBe('↓');
  await expect(header(page, 'is_container')).toHaveAttribute('aria-sort', 'none');

  // From the keyboard: Enter and Space on a focused header, which keeps the focus.
  await header(page, 'stored_count').focus();
  await page.keyboard.press('Enter');
  expect(await shown(page)).toEqual(names('Bravo', 'Delta', 'Alpha', 'Charlie'));
  await expect(header(page, 'stored_count')).toBeFocused();
  await page.keyboard.press(' ');
  expect(await shown(page)).toEqual(names('Alpha', 'Bravo', 'Charlie', 'Delta'));
  await expect(page.locator('#sort-badge')).toBeHidden();

  // Editing does not move a row (the sort is applied when it changes): renamed, Alpha stays first until the next sort.
  const name = page.locator(`.ref-table .row[data-name="${p} Alpha"] [data-col="name"] input`);
  const done = page.waitForResponse((r) => r.url().includes('/api/ref/items/') && r.request().method() === 'PATCH');
  await name.fill(`${p} Zulu`);
  await name.press('Enter');
  await done;
  expect(await shown(page)).toEqual(names('Zulu', 'Bravo', 'Charlie', 'Delta'));
  await header(page, 'name').click();
  expect(await shown(page)).toEqual(names('Bravo', 'Charlie', 'Delta', 'Zulu'));

  // A new row's draft stays right under the header whatever the sort.
  await page.locator('#btn-add').click();
  await header(page, 'name').click();
  expect(await shown(page)).toEqual(names('Zulu', 'Delta', 'Charlie', 'Bravo'));
  expect(await page.locator('.ref-table .row.header').evaluate((h) => h.nextElementSibling.classList.contains('new'))).toBe(true);
});

test('the Sort menu in the Library: columns in order, flipped, removed; the sort is remembered per section', async ({ page, pack }) => {
  const { p, names } = await fixture(pack);
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(p);
  await expect(page.locator('#btn-sort')).toHaveAttribute('title', 'Sort: Name. Click column headers to sort by them, in order.');
  await page.locator('#btn-sort').click();
  await expect(page.locator('.sort-panel')).toContainText('Sorted by name');
  await expect(page.locator('.sort-panel .sort-note')).toContainText('column’s header');
  await expect(page.locator('.sort-add option')).toHaveText(['+ sort by…', 'Name', 'Category', 'Stored in', 'Owner', 'Container', 'Compartments', 'Warning', 'On lists', 'Stored here']);
  // By how many compartments, the most first; what is not a container has none to count and comes last.
  await page.locator('.sort-add').selectOption('compartments');
  expect(await shown(page)).toEqual(names('Alpha', 'Charlie', 'Bravo', 'Delta'));
  await expect(header(page, 'compartments')).toHaveAttribute('aria-sort', 'descending');
  // ...then by category.
  await expect(page.locator('.sort-add option').first()).toHaveText('+ then by…');
  await page.locator('.sort-add').selectOption('item_category_id');
  expect(await sortKeys(page)).toEqual(['compartments ↓', 'item_category_id ↑']);
  expect(await arrow(page, 'compartments')).toBe('↓1');
  expect(await arrow(page, 'item_category_id')).toBe('↑2');
  // Turned round, the fewest first, and still the ones without any last.
  await page.locator('.sort-item[data-sort-key="compartments"] .sort-dir').click();
  expect(await shown(page)).toEqual(names('Charlie', 'Alpha', 'Bravo', 'Delta'));
  expect(await arrow(page, 'compartments')).toBe('↑1');
  // Removed: the category is in charge (Ka before Kb, then by name).
  await page.locator('.sort-item[data-sort-key="compartments"] .sort-remove').click();
  expect(await shown(page)).toEqual(names('Bravo', 'Alpha', 'Charlie', 'Delta'));
  expect(await sortKeys(page)).toEqual(['item_category_id ↑']);
  expect(await arrow(page, 'compartments')).toBe('');
  await page.keyboard.press('Escape');
  await expect(page.locator('.sort-panel')).toHaveCount(0);
  // A header click shows in the menu too.
  await header(page, 'list_count').click();
  await expect(page.locator('#btn-sort')).toHaveAttribute('title', 'Sort: Category ↑, On lists ↓. Click column headers to sort by them, in order.');
  await header(page, 'list_count').click();
  await header(page, 'list_count').click();

  // The sort is remembered in the browser.
  await page.reload();
  await expect(page.locator('.ref-table .row[data-id]').first()).toBeVisible();
  await page.locator('.filter-box').fill(p);
  await expect(page.locator('#sort-badge')).toHaveText('1');
  expect(await shown(page)).toEqual(names('Bravo', 'Alpha', 'Charlie', 'Delta'));
  await expect(header(page, 'item_category_id')).toHaveAttribute('aria-sort', 'ascending');

  // Each section has its own: the categories are by name, until sorted by how many items they have.
  await page.locator('.settings-nav a', { hasText: 'Categories' }).click();
  await expect(page.locator('.settings-body h2')).toHaveText('Categories');
  await page.locator('.filter-box').fill(p);
  await expect(page.locator('#sort-badge')).toBeHidden();
  expect(await shown(page)).toEqual(names('Ka', 'Kb'));
  await header(page, 'item_count').click();
  expect(await shown(page)).toEqual(names('Kb', 'Ka'));
  // A colour sorts the ones without last, whichever way round.
  await header(page, 'item_count').click();
  await header(page, 'item_count').click();
  await header(page, 'color').click();
  expect(await shown(page)).toEqual(names('Ka', 'Kb'));
  await header(page, 'color').click();
  expect(await shown(page)).toEqual(names('Ka', 'Kb'));
  await page.reload();
  await expect(page.locator('.ref-table .row[data-id]').first()).toBeVisible();
  await page.locator('.filter-box').fill(p);
  await expect(header(page, 'color')).toHaveAttribute('aria-sort', 'descending');
  await page.locator('#btn-sort').click();
  await page.locator('.sort-clear').click();
  await expect(page.locator('#sort-badge')).toBeHidden();
  await expect(header(page, 'color')).toHaveAttribute('aria-sort', 'none');
  // And the items kept theirs.
  await page.goto('/#/library?section=items');
  await expect(page.locator('.settings-body h2')).toHaveText('Items');
  await expect(page.locator('#sort-badge')).toHaveText('1');
});
