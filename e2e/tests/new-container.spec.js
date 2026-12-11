// A container given its compartments as it is made (static/js/pages/library.js,
// list/additem.js, compartments.js compartmentsInput, state.js createItem):
// in a new row of the Library, and in the New item dialog of a list.
import { test, expect, uid, openList, saved, toast } from './helpers.js';

const refRow = (page, name) => page.locator(`.ref-table .row[data-name="${name}"]`);
const draft = (page) => page.locator('.ref-table .row.new');
const field = (rowLocator, col) => rowLocator.locator(`[data-col="${col}"]`).locator('input, select').first();
/** The compartments the server has for an item, in the order they were made. */
async function compartmentsOf(page, itemId) {
  const all = await (await page.request.get('/api/ref/compartments')).json();
  return all.filter((c) => c.item_id === itemId).sort((a, b) => a.id - b.id).map((c) => c.name);
}

test('a new row in the Library takes a container’s compartments, separated by commas', async ({ page, pack }) => {
  const a = `Duffel ${uid()}`, b = `Tote ${uid()}`;
  await page.goto('/#/library');
  await page.locator('#btn-add').click();
  const box = field(draft(page), 'compartments');
  // Only a container has compartments: the box waits for Container to be ticked.
  await expect(box).toBeDisabled();
  await expect(box).toHaveAttribute('title', /Only a container has compartments/);
  await field(draft(page), 'name').fill(a);
  await field(draft(page), 'item_category_id').selectOption({ label: 'Bags' });
  await field(draft(page), 'is_container').check();
  await expect(box).toBeEnabled();
  await expect(box).toHaveAttribute('placeholder', /Main, Lid Pocket/);
  // A name too long is named, and nothing is made.
  await box.fill(`Main, ${'x'.repeat(128)}`);
  await box.press('Enter');
  await expect(toast(page)).toContainText('too long');
  await expect(box).toHaveClass(/invalid/);
  await expect(refRow(page, a)).toHaveCount(0);
  // Trimmed, empty ones and repeats (whatever their case) left out, in the order typed.
  await box.fill(' Main, Lid Pocket, , main,Side Pocket ');
  let made = page.waitForResponse((r) => r.url().includes('/api/ref/compartments') && r.request().method() === 'POST' && r.request().postDataJSON().name === 'Side Pocket');
  await box.press('Enter');
  await made;
  const item = await pack.track('items', a);
  expect(item).toMatchObject({ is_container: true });
  expect(await compartmentsOf(page, item.id)).toEqual(['Main', 'Lid Pocket', 'Side Pocket']);
  // The new row shows them straight away, and the next draft starts with an empty, disabled box.
  await expect(refRow(page, a).locator('.compartments-btn')).toHaveText('Main, Lid Pocket, Side Pocket');
  await expect(draft(page)).toHaveCount(1);
  await expect(field(draft(page), 'name')).toBeFocused();
  await expect(field(draft(page), 'compartments')).toHaveValue('');
  await expect(field(draft(page), 'compartments')).toBeDisabled();
  // Typed, then Container unticked again: the item is made without them.
  await field(draft(page), 'name').fill(b);
  await field(draft(page), 'item_category_id').selectOption({ label: 'Bags' });
  await field(draft(page), 'is_container').check();
  await field(draft(page), 'compartments').fill('Front');
  await field(draft(page), 'is_container').uncheck();
  await expect(field(draft(page), 'compartments')).toBeDisabled();
  const done = page.waitForResponse((r) => r.url().includes('/api/ref/items') && r.request().method() === 'POST');
  await draft(page).locator('button.save').click();
  await done;
  const tote = await pack.track('items', b);
  expect(tote).toMatchObject({ is_container: false });
  expect(await compartmentsOf(page, tote.id)).toEqual([]);
  await expect(refRow(page, b).locator('[data-col="compartments"]')).toHaveText('—');
});

test('when a compartment cannot be made, the item stays and a toast names it', async ({ page, pack }) => {
  const name = `Crate ${uid()}`;
  await page.goto('/#/library');
  // The server refuses the second compartment.
  let n = 0;
  await page.route('**/api/ref/compartments', (route) => (++n === 2
    ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'the shelf is full' }) })
    : route.continue()));
  await page.locator('#btn-add').click();
  await field(draft(page), 'name').fill(name);
  await field(draft(page), 'item_category_id').selectOption({ label: 'Bags' });
  await field(draft(page), 'is_container').check();
  await field(draft(page), 'compartments').fill('Top, Middle, Bottom');
  await draft(page).locator('button.save').click();
  await expect(toast(page)).toContainText(`Made ${name}, but not its compartment “Middle”`);
  await expect(toast(page)).toContainText('the shelf is full');
  const item = await pack.track('items', name);
  expect(await compartmentsOf(page, item.id)).toEqual(['Top', 'Bottom']);
  await expect(refRow(page, name).locator('.compartments-btn')).toHaveText('Top, Bottom');
});

test('the New item dialog of a list takes a container’s compartments', async ({ page, pack }) => {
  const list = await pack.list('Comp', [['Car', null]]);
  const name = `Pannier ${uid()}`;
  await openList(page, list);
  await page.locator('#btn-add-item').click();
  await page.keyboard.type(name);
  await page.locator('.combo-opt.create').click();
  const dialog = page.locator('.modal.new-item');
  const box = dialog.locator('#new-item-compartments');
  // Shown once Container is ticked.
  await expect(box).toBeHidden();
  await dialog.locator('select').first().selectOption({ label: 'Bags' });
  await dialog.locator('#new-item-container').check();
  await expect(box).toBeVisible();
  await expect(box).toBeEnabled();
  await box.fill(`Left, ${'y'.repeat(130)}`);
  await dialog.locator('button.primary').click();
  await expect(toast(page)).toContainText('too long');
  await expect(dialog).toBeVisible();
  await box.fill('Left, Right, left');
  // Created with its compartments, and on to the list as any new item.
  const done = saved(page, 'POST');
  await dialog.locator('button.primary').click();
  await done;
  await expect(dialog).toHaveCount(0);
  const item = await pack.track('items', name);
  expect(item).toMatchObject({ is_container: true });
  expect(await compartmentsOf(page, item.id)).toEqual(['Left', 'Right']);
  expect((await pack.fetch(list.id)).entry(name)).toBeTruthy();
  // Its box on the list shows the compartments at once.
  await expect(page.locator(`.pk-box:has(> .row.entry[data-name="${name}"]) .pk-comp`)).toHaveCount(2);
});
