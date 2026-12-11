// The categories lists are grouped by (static/js/listcats.js): made and
// assigned on the Lists page, in the New list dialog and from a list's ⋯
// menu; renamed and deleted in the Categories dialog.
import { test, expect, uid, openList, listMenu, toast } from './helpers.js';

const listRow = (page, name) => page.locator(`.lists-table .row[data-name="${name}"]`);
const picker = (page, name) => listRow(page, name).locator('.cat-cell select');
/** What the Lists table shows, top to bottom: "# group", "## category" and the lists' names. */
const outline = (page) => page.locator('.lists-table > .row:not(.header)').evaluateAll((rows) => rows.map((r) => {
  const text = r.firstElementChild.firstChild.textContent;
  if (r.classList.contains('group-row')) return `# ${text}`;
  if (r.classList.contains('cat-row')) return `## ${text}`;
  return r.dataset.name;
}));
const listsSaved = (page) => page.waitForResponse((r) => /\/api\/lists\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');

test('the Lists page shows the lists of a category together, those in none last', async ({ page }) => {
  await page.goto('/#/lists');
  await expect(listRow(page, 'Paris 2027')).toBeVisible();
  const rows = await outline(page);
  // The demo lists: within the ordinary lists and within the templates, by category.
  const at = (x) => rows.indexOf(x);
  expect(rows[0]).toBe('# Lists');
  expect(at('## Outings')).toBeLessThan(at('Park Day'));
  expect(at('Park Day')).toBeLessThan(at('## Trips'));
  expect(at('## Trips')).toBeLessThan(at('Paris 2027'));
  expect(at('Paris 2027')).toBeLessThan(at('# Templates'));
  expect(at('# Templates')).toBeLessThan(at('## Camping'));
  expect(at('## Camping')).toBeLessThan(at('Camping Weekend'));
  expect(at('Camping Weekend')).toBeLessThan(at('## No category'));
  expect(at('## No category')).toBeLessThan(at('Cold Weather Add-on'));
  await expect(picker(page, 'Paris 2027').locator('option:checked')).toHaveText('Trips');
  await expect(picker(page, 'Cold Weather Add-on').locator('option:checked')).toHaveText('No category');
  // The filter finds a list by its category too.
  await page.locator('.filter-box').fill('trips');
  await expect(page.locator('.lists-table .row[data-name]')).toHaveCount(1);
  await expect(listRow(page, 'Paris 2027')).toBeVisible();
});

test('a list is put in a category from its row: one made on the spot, another, none', async ({ page, pack }) => {
  const a = await pack.list('Cat A', [['Sun Hat', null]]);
  const b = await pack.list('Cat B');
  const cat = `Zz Hikes ${uid()}`;
  await page.goto('/#/lists');
  await expect(picker(page, a.name).locator('option:checked')).toHaveText('No category');

  // "New category…" asks for a name, makes the category and puts the list in it.
  await picker(page, a.name).selectOption({ label: 'New category…' });
  const prompt = page.locator('.modal', { hasText: 'New list category' });
  await prompt.locator('input').fill(cat);
  let saved = listsSaved(page);
  await prompt.locator('button.primary').click();
  await saved;
  const made = await pack.track('list_categories', cat);
  expect(made).toMatchObject({ name: cat });
  expect((await pack.fetch(a.id)).list_category_id).toBe(made.id);
  await expect(listRow(page, a.name)).toHaveAttribute('data-category', cat);
  await expect(picker(page, a.name).locator('option:checked')).toHaveText(cat);
  // The list is now under the category's heading; the other one is still in none.
  let rows = await outline(page);
  expect(rows.indexOf(`## ${cat}`)).toBe(rows.indexOf(a.name) - 1);
  expect(rows.indexOf(b.name)).toBeLessThan(rows.indexOf('# Templates'));
  // The new category is offered on every row.
  saved = listsSaved(page);
  await picker(page, b.name).selectOption({ label: cat });
  await saved;
  await expect(page.locator(`.lists-table .cat-row[data-category="${cat}"] .group-count`)).toHaveText('2');
  rows = await outline(page);
  expect(rows.slice(rows.indexOf(`## ${cat}`) + 1, rows.indexOf(`## ${cat}`) + 3).sort()).toEqual([a.name, b.name].sort());
  // The same name again (in another case) is the category there is, not a second one.
  await picker(page, b.name).selectOption({ label: 'No category' });
  await expect(listRow(page, b.name)).toHaveAttribute('data-category', '');
  await picker(page, b.name).selectOption({ label: 'New category…' });
  await prompt.locator('input').fill(cat.toUpperCase());
  saved = listsSaved(page);
  await prompt.locator('button.primary').click();
  await saved;
  expect((await pack.fetch(b.id)).list_category_id).toBe(made.id);
  expect((await (await page.request.get('/api/ref/list_categories')).json()).filter((c) => c.name.toLowerCase() === cat.toLowerCase())).toHaveLength(1);

  // Back to none.
  saved = listsSaved(page);
  await picker(page, a.name).selectOption({ label: 'No category' });
  await saved;
  expect((await pack.fetch(a.id)).list_category_id).toBeNull();
  await expect(listRow(page, a.name)).toHaveAttribute('data-category', '');
  // Nothing else about the list changed.
  expect((await pack.fetch(a.id)).entries).toHaveLength(1);
});

test('the Categories dialog adds, renames and deletes; deleting a category keeps its lists', async ({ page, pack }) => {
  const cat = await pack.createRef('list_categories', { name: `Zz Old ${uid()}` });
  const list = await pack.list('Cat Kept', [['Sun Hat', null]]);
  expect((await page.request.patch(`/api/lists/${list.id}`, { data: { list_category_id: cat.id } })).status()).toBe(200);
  await page.goto('/#/lists');
  await expect(listRow(page, list.name)).toHaveAttribute('data-category', cat.name);

  await page.locator('#btn-list-categories').click();
  const dialog = page.locator('.modal.list-cats');
  const catRow = dialog.locator(`.row[data-id="${cat.id}"]`);
  await expect(catRow).toContainText('1 list');
  // Add one.
  const added = `Zz Added ${uid()}`;
  await dialog.locator('#btn-add-list-category').click();
  await dialog.locator('.row.new input').first().fill(added);
  const created = page.waitForResponse((r) => r.url().endsWith('/api/ref/list_categories') && r.request().method() === 'POST');
  await dialog.locator('.row.new input').first().press('Enter');
  await created;
  await expect(dialog.locator('.row.new')).toHaveCount(0);
  const addedRow = await pack.track('list_categories', added);
  expect(addedRow).toMatchObject({ name: added, list_count: 0 });
  // Rename: type over the name.
  const renamed = `Zz New ${uid()}`;
  const patched = page.waitForResponse((r) => r.url().endsWith(`/api/ref/list_categories/${cat.id}`) && r.request().method() === 'PATCH');
  await catRow.locator('input').first().fill(renamed);
  await catRow.locator('input').first().press('Enter');
  await patched;
  // A name that is taken is refused.
  await dialog.locator(`.row[data-id="${addedRow.id}"] input`).first().fill(renamed);
  await dialog.locator(`.row[data-id="${addedRow.id}"] input`).first().press('Enter');
  await expect(toast(page)).toContainText('already a list category with that name');
  // Closing the dialog shows the page with the new name.
  await dialog.locator('.modal-foot button.primary').click();
  await expect(dialog).toBeHidden();
  await expect(listRow(page, list.name)).toHaveAttribute('data-category', renamed);
  await expect(page.locator(`.lists-table .cat-row[data-category="${renamed}"]`)).toBeVisible();

  // Delete it: the list stays, in no category.
  await page.locator('#btn-list-categories').click();
  page.once('dialog', (d) => d.accept());
  const deleted = page.waitForResponse((r) => r.url().endsWith(`/api/ref/list_categories/${cat.id}`) && r.request().method() === 'DELETE');
  await catRow.locator('button.danger, button[aria-label^="Delete"]').first().click();
  await deleted;
  await expect(catRow).toHaveCount(0);
  await dialog.locator('.modal-foot button.primary').click();
  await expect(listRow(page, list.name)).toHaveAttribute('data-category', '');
  await expect(page.locator(`.lists-table .cat-row[data-category="${renamed}"]`)).toHaveCount(0);
  const got = await pack.fetch(list.id);
  expect(got.list_category_id).toBeNull();
  expect(got.entries).toHaveLength(1);
});

test('a new list is made in a category, and a list’s category is changed from its ⋯ menu', async ({ page, pack }) => {
  const cat = await pack.createRef('list_categories', { name: `Zz Made ${uid()}` });
  const other = await pack.createRef('list_categories', { name: `Zz Other ${uid()}` });
  const name = `Cat New ${uid()}`;
  await page.goto('/#/lists');
  await page.locator('#btn-new-list').click();
  const dialog = page.locator('.modal.new-list');
  await expect(dialog.locator('#new-list-category option:checked')).toHaveText('No category');
  await dialog.locator('#new-list-name').fill(name);
  await dialog.locator('#new-list-category').selectOption({ label: cat.name });
  await dialog.locator('button.primary').click();
  await expect(page).toHaveURL(/#\/list\?id=\d+$/);
  const made = await pack.trackListByName(name);
  expect(made.list_category_id).toBe(cat.id);

  // From the list itself.
  await listMenu(page, 'Category…');
  const pick = page.locator('.modal.list-category');
  await expect(pick.locator('select option:checked')).toHaveText(cat.name);
  await pick.locator('select').selectOption({ label: other.name });
  await pick.locator('button.primary').click();
  await expect(toast(page)).toContainText(`is now in “${other.name}”`);
  expect((await pack.fetch(made.id)).list_category_id).toBe(other.id);
  await listMenu(page, 'Category…');
  await pick.locator('select').selectOption({ label: 'No category' });
  await pick.locator('button.primary').click();
  await expect(toast(page)).toContainText('is in no category now');
  expect((await pack.fetch(made.id)).list_category_id).toBeNull();

  // A list made from another starts in that one's category.
  await page.request.patch(`/api/lists/${made.id}`, { data: { list_category_id: cat.id } });
  await page.goto('/#/lists');
  await listRow(page, name).locator('button.copy').click();
  await expect(dialog.locator('#new-list-category option:checked')).toHaveText(cat.name);
});
