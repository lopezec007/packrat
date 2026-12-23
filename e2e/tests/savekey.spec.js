// Ctrl+Enter saves (static/js/savekey.js): any dialog, from any of its
// boxes, a new row, and the comments on a list.
import { test, expect, uid, openList, listMenu, row, rowById, saved, toast } from './helpers.js';

const refSaved = (page, method = 'PATCH') => page.waitForResponse((r) => r.url().includes('/api/ref/') && r.request().method() === method);

test('in a dialog Ctrl+Enter does what its main button does, from a box of several lines too, and once', async ({ page, pack }) => {
  const list = await pack.list('Key', [['Sun Hat', null]]);
  const name = `Compass ${uid()}`;
  await openList(page, list);
  await page.locator('#btn-add-item').click();
  await page.keyboard.type(name);
  await page.locator('.combo-opt.create').click();
  const dialog = page.locator('.modal.new-item');
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/ref/items')) posts++; });
  await dialog.locator('#new-item-comments').fill('Points north.');
  // What is missing is asked for, as the button would.
  await page.keyboard.press('Control+Enter');
  await expect(toast(page)).toContainText('Pick a category');
  await dialog.locator('select').first().selectOption({ label: 'Camp' });
  // Enter alone is a new line there.
  await dialog.locator('#new-item-comments').press('End');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('#new-item-comments')).toHaveValue('Points north.\n');
  const done = saved(page, 'POST');
  await page.keyboard.press('Control+Enter');
  await done;
  await expect(dialog).toHaveCount(0);
  await pack.track('items', name);
  await expect(row(page, name)).toBeVisible();
  expect(posts).toBe(1);
  // In a one-line box, where Enter saves already, it saves once as well.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await listMenu(page, 'Rename…');
  let patches = 0;
  page.on('request', (r) => { if (r.method() === 'PATCH') patches++; });
  await page.locator('.modal input').fill(`${list.name} again`);
  const renamed = saved(page);
  await page.keyboard.press('Control+Enter');
  await renamed;
  await expect(page.locator('.modal')).toHaveCount(0);
  expect(patches).toBe(1);
});

test('of two dialogs the top one is saved; one without a main button is left alone', async ({ page, pack }) => {
  const list = await pack.list('Key', [['Car', null], ['Socks', 'Car']]);
  await openList(page, list);
  await row(page, 'Socks').hover();
  await row(page, 'Socks').locator('button.edit-item').click();
  const category = `Knits ${uid()}`;
  await page.locator('.modal.edit-item select').first().selectOption({ label: 'New category…' });
  await page.locator('.modal', { hasText: 'New category' }).last().locator('input').fill(category);
  const done = refSaved(page, 'POST');
  await page.keyboard.press('Control+Enter');
  await done;
  await pack.track('item_categories', category);
  await expect(page.locator('.modal')).toHaveCount(1);
  await expect(page.locator('.modal.edit-item')).toBeVisible();
  await page.locator('.modal.edit-item .modal-foot button', { hasText: 'Cancel' }).click();
  // Removing a container with things in it asks what becomes of them: there is no answer to take for granted.
  await row(page, 'Car').hover();
  await row(page, 'Car').locator('button.delete').click();
  await expect(page.locator('.modal')).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.modal')).toBeVisible();
  await page.locator('.modal button', { hasText: 'Cancel' }).click();
  expect((await pack.fetch(list.id)).entries).toHaveLength(2);
});

test('Ctrl+Enter saves a new row, an entry’s boxes and the comments on a list', async ({ page, pack }) => {
  const list = await pack.list('Key', [['Sun Hat', null]]);
  await openList(page, list);
  // The add-entry row: with the item still being looked up, the one marked is taken and added.
  await page.locator('#btn-add-item').click();
  await page.keyboard.type('camp chair');
  await expect(page.locator('.combo-opt.active')).toContainText('Camp Chair');
  let done = saved(page, 'POST');
  await page.keyboard.press('Control+Enter');
  await done;
  await expect(row(page, 'Camp Chair')).toBeVisible();
  // In an empty box it adds nothing.
  await page.keyboard.press('Control+Enter');
  await expect(toast(page)).toContainText('Pick the item to add');
  expect((await pack.fetch(list.id)).entries).toHaveLength(2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // A box of an entry.
  const hat = rowById(page, list.rows[0].id);
  await hat.locator('.qty-input').fill('3');
  done = saved(page);
  await hat.locator('.qty-input').press('Control+Enter');
  await done;
  expect((await pack.fetch(list.id)).entry('Sun Hat').quantity).toBe(3);
  // The comments: saved at once, the cursor still in the box.
  const comments = page.locator('#list-comments');
  if (!(await comments.isVisible())) await page.locator('#btn-list-comments').click();
  await comments.fill('Leave at nine.');
  done = saved(page);
  await comments.press('Control+Enter');
  await done;
  await expect(comments).toBeFocused();
  await expect(comments).toHaveValue('Leave at nine.');
  expect((await pack.fetch(list.id)).comments).toBe('Leave at nine.');

  // The Library's new row: one is saved, and no other is started.
  const name = `Whisk ${uid()}`;
  await page.goto('/#/library');
  await page.locator('#btn-add').click();
  const draft = page.locator('.ref-table .row.new');
  await draft.locator('[data-col="item_category_id"] select').selectOption({ label: 'Camp' });
  await draft.locator('[data-col="name"] input').fill(name);
  done = refSaved(page, 'POST');
  await page.keyboard.press('Control+Enter');
  await done;
  await pack.track('items', name);
  await expect(draft).toHaveCount(0);
  await expect(page.locator(`.ref-table .row[data-name="${name}"]`)).toBeVisible();
  await page.goto('/#/settings');
  await expect(page.locator('.keys-grid')).toContainText('Save what is being filled in');
});
