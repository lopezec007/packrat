// Whose an item is (Items.Owner_ID): one of Burrow's users or nobody, set in
// the Library's table and in the item's dialogs, and shown as a letter in the
// owner's colour after the category's icon (static/js/state.js ownerChip).
import { test, expect, uid, openList, row, rowNames, saved } from './helpers.js';

const refRow = (page, name) => page.locator(`.ref-table .row[data-name="${name}"]`);
const refSaved = (page, method = 'PATCH') => page.waitForResponse((r) => r.url().includes('/api/ref/items') && r.request().method() === method);
const user = (pack, name) => pack.ref.users.find((u) => u.name === name);
const itemNow = async (page, id) => (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === id);

test('an item’s owner is set and cleared in the Library, sorted by and found by name', async ({ page, pack }) => {
  const camp = pack.ref.item_categories.find((c) => c.name === 'Camp').id;
  const p = `Own${uid()}`;
  const item = await pack.createRef('items', { name: `${p} One`, item_category_id: camp });
  await pack.createRef('items', { name: `${p} Two`, item_category_id: camp, owner_id: user(pack, 'Alex').id });
  await page.goto('/#/library');
  const owner = refRow(page, item.name).locator('[data-col="owner_id"] select');
  await expect(owner.locator('option').first()).toHaveText('—');
  await expect(owner).toHaveValue('');
  await expect(refRow(page, item.name).locator('.owner-chip')).toHaveCount(0);
  let done = refSaved(page);
  await owner.selectOption({ label: 'Jordan' });
  await done;
  expect((await itemNow(page, item.id)).owner_id).toBe(user(pack, 'Jordan').id);
  const chip = refRow(page, item.name).locator('.cat-icon-slot .owner-chip');
  await expect(chip).toHaveText('J');
  await expect(chip).toHaveAttribute('title', 'Owner: Jordan');
  await expect(chip).toHaveAttribute('aria-label', 'Owner: Jordan');
  await expect(chip).toHaveCSS('background-color', 'rgb(242, 142, 43)');
  await expect(chip).toHaveCSS('color', 'rgb(0, 0, 0)');
  // The filter finds it by its owner's name; the column sorts by it.
  await page.locator('.filter-box').fill(`${p} jordan`);
  await expect(refRow(page, item.name)).toBeVisible();
  await expect(refRow(page, `${p} Two`)).toBeHidden();
  await page.locator('.filter-box').fill(p);
  await page.locator('.ref-table .row.header [data-col="owner_id"]').click();
  const shown = await page.locator('.ref-table .row[data-id]:not([hidden])').evaluateAll((rows) => rows.map((r) => r.dataset.name));
  expect(shown).toEqual([`${p} Two`, `${p} One`]); // Alex, then Jordan
  // The hierarchy has the letter too.
  await page.locator('#btn-view-hierarchy').click();
  await expect(page.locator(`.pack.lib .row.entry[data-name="${item.name}"] .owner-chip`)).toHaveText('J');
  await page.locator('#btn-view-table').click();
  done = refSaved(page);
  await owner.selectOption({ label: '—' });
  await done;
  expect((await itemNow(page, item.id)).owner_id).toBeNull();
  await expect(chip).toHaveCount(0);
});

test('on a list an owned item has its owner’s letter after its icon; the item’s dialogs ask for the owner', async ({ page, pack }) => {
  const list = await pack.list('Owners', [['Car', null], ['Camera', 'Car'], ['Socks', 'Car']]); // (the demo's Camera is Alex's; the socks are nobody's)
  await openList(page, list);
  const chip = row(page, 'Camera').locator('.name > .owner-chip');
  await expect(chip).toHaveText('A');
  await expect(row(page, 'Socks').locator('.owner-chip')).toHaveCount(0);
  // It makes the row no taller, and stays (as the icon does) with the category and storage location hidden.
  const height = async (name) => (await row(page, name).boundingBox()).height;
  expect(Math.abs((await height('Camera')) - (await height('Socks')))).toBeLessThanOrEqual(1);
  await page.locator('.filter-box').fill('alex');
  expect(await rowNames(page)).toEqual(['Car', 'Camera']);
  await page.locator('.filter-box').fill('');

  // A new item, made from the list: nobody's until it is said whose.
  const name = `Kite ${uid()}`;
  await page.locator('#btn-add-item').click();
  await page.keyboard.type(name);
  await page.locator('.combo-opt.create').click();
  const dialog = page.locator('.modal.new-item');
  await expect(dialog.locator('#new-item-owner option')).toHaveText(['No owner', ...pack.ref.users.map((u) => u.name)]);
  await expect(dialog.locator('#new-item-owner')).toHaveValue('');
  await dialog.locator('select').first().selectOption({ label: 'Camp' });
  await dialog.locator('#new-item-owner').selectOption({ label: 'Jordan' });
  let done = saved(page, 'POST');
  await dialog.locator('button.primary').click();
  await done;
  const item = await pack.track('items', name);
  expect(item.owner_id).toBe(user(pack, 'Jordan').id);
  await expect(row(page, name).locator('.owner-chip')).toHaveText('J');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // Changed to nobody's in the item's own dialog.
  await row(page, name).hover();
  await row(page, name).locator('button.edit-item').click();
  await expect(page.locator('#edit-item-owner option:checked')).toHaveText('Jordan');
  await page.locator('#edit-item-owner').selectOption('');
  done = refSaved(page);
  await page.locator('.modal.edit-item button.primary').click();
  await done;
  expect((await itemNow(page, item.id)).owner_id).toBeNull();
  await expect(row(page, name).locator('.owner-chip')).toHaveCount(0);
});
