// The statuses of lists (static/js/liststatus.js): how far along a list is ("In-Progress", "Final"), each with
// an icon and a colour. They are made in the Statuses dialog of the Lists page, and given to a list from its
// row there, or from its own page (the tag beside its name, the ⋯ menu). They are not the statuses of entries.
import { test, expect, uid, openList, toast } from './helpers.js';

const listRow = (page, name) => page.locator(`.lists-table .row[data-name="${name}"]`);
const pick = (page, name) => listRow(page, name).locator('.ls-pick');
const listSaved = (page) => page.waitForResponse((r) => /\/api\/lists\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');
const statusSaved = (page, method = 'PATCH') => page.waitForResponse((r) => /\/api\/ref\/list_statuses(\/\d+)?$/.test(r.url()) && r.request().method() === method);
const menuItem = (page, label) => page.locator('.ls-menu [role="menuitem"]', { hasText: label });

test('the Lists page shows each list\'s status as a tag, and the filter finds a list by it', async ({ page }) => {
  await page.goto('/#/lists');
  await expect(listRow(page, 'Paris 2027')).toBeVisible();
  await expect(pick(page, 'Paris 2027').locator('.ls-chip .ls-name')).toHaveText('In-Progress');
  await expect(pick(page, 'Camping Weekend').locator('.ls-chip .ls-name')).toHaveText('Final');
  // Each has its icon, in its colour.
  await expect(pick(page, 'Paris 2027').locator('.ls-chip svg path')).toHaveCount(1);
  expect(await pick(page, 'Paris 2027').locator('.ls-chip').evaluate((e) => e.style.getPropertyValue('--ls'))).toMatch(/^#[0-9a-f]{6}$/);
  // A list without one shows a dash, which is the button that gives it one.
  await expect(pick(page, 'Park Day').locator('.ls-chip')).toHaveCount(0);
  await expect(pick(page, 'Park Day')).toHaveText('—');
  await expect(page.locator('.lists-table .row.header')).toContainText('Entries by status');
  await page.locator('.filter-box').fill('final');
  await expect(page.locator('.lists-table .row[data-name]')).toHaveCount(1);
  await expect(listRow(page, 'Camping Weekend')).toBeVisible();
});

test('a status is made with an icon and a colour, given to a list, changed from the list\'s page, and deleted', async ({ page, pack }) => {
  const list = await pack.list('Ls A', [['Sun Hat', null]]);
  const name = `Zz Review ${uid()}`;
  await page.goto('/#/lists');
  await expect(pick(page, list.name)).toHaveText('—');

  // The dialog: add one, then give it an icon and a colour.
  await page.locator('#btn-list-statuses').click();
  const dialog = page.locator('.modal.list-statuses');
  await expect(dialog).toContainText('They are not the statuses of the entries on a list');
  await dialog.locator('#btn-add-list-status').click();
  await dialog.locator('.row.new input').first().fill(name);
  let done = statusSaved(page, 'POST');
  await dialog.locator('.row.new input').first().press('Enter');
  expect((await done).status()).toBe(201);
  const made = await pack.track('list_statuses', name);
  expect(made).toMatchObject({ name, icon: null, color: null, list_count: 0 });
  const statusRow = dialog.locator(`.row[data-id="${made.id}"]`);
  await statusRow.locator('.icon-pick-btn').click();
  await page.locator('.popover .icon-search').fill('umbrella');
  done = statusSaved(page);
  await page.locator('.popover .icon-opt[data-icon="umbrella"]').click();
  await done;
  await expect(statusRow.locator('.icon-pick-btn')).toHaveText('umbrella');
  await statusRow.locator('[data-col="color"] .swatch').click();
  done = statusSaved(page);
  await page.locator('.popover .swatch-opt[title="#edc948"]').click();
  await done;
  await expect(dialog).toBeVisible(); // (the pickers open over the dialog, and choosing in one does not close it)
  let row = (await (await page.request.get('/api/ref/list_statuses')).json()).find((s) => s.id === made.id);
  expect(row).toMatchObject({ icon: 'umbrella', color: '#edc948' });
  expect(row.icon_path).toMatch(/^M/);
  await dialog.locator('.modal-foot button.primary').click();
  await expect(dialog).toBeHidden();

  // From the list's row: the menu has every status, with the new one last (they are in the order made).
  await pick(page, list.name).click();
  await expect(page.locator('.ls-menu [role="menuitem"]').last()).toHaveText(/statuses…$/);
  expect(await page.locator('.ls-menu [role="menuitem"] .menu-label').allTextContents()).toEqual(['In-Progress', 'Final', name, 'No status', 'Edit statuses…']);
  done = listSaved(page);
  await menuItem(page, name).click();
  expect((await done).status()).toBe(200);
  await expect(pick(page, list.name).locator('.ls-chip .ls-name')).toHaveText(name);
  expect(await pick(page, list.name).locator('.ls-chip').evaluate((e) => e.style.getPropertyValue('--ls'))).toBe('#edc948');
  await expect(pick(page, list.name).locator('.ls-chip svg path')).toHaveCount(1);
  expect((await pack.fetch(list.id)).list_status_id).toBe(made.id);
  expect((await (await page.request.get('/api/ref/list_statuses')).json()).find((s) => s.id === made.id).list_count).toBe(1);
  // Its entries' statuses have nothing to do with it.
  expect((await pack.fetch(list.id)).entry('Sun Hat').status).toBe('In Storage Location');

  // On the list's own page the tag is beside the list's name (its icon alone, at this width: the name is in the tooltip).
  await openList(page, list);
  const tag = page.locator('#list-status');
  await expect(tag).toBeVisible();
  await expect(tag).toHaveAttribute('title', new RegExp(name));
  await expect(tag.locator('.ls-chip svg path')).toHaveCount(1);
  await tag.click();
  done = listSaved(page);
  await menuItem(page, 'No status').click();
  await done;
  await expect(toast(page)).toContainText('has no status now');
  // Without one the tag is still there, to give it one (below); so is the ⋯ menu's Status….
  await expect(tag).toBeVisible();
  await expect(tag.locator('.ls-chip')).toHaveCount(0);
  await expect(tag).toHaveAttribute('title', /none/);
  expect((await pack.fetch(list.id)).list_status_id).toBeNull();
  await page.locator('#btn-list-menu').click();
  await expect(page.locator('.menu button', { hasText: /^Status…/ }).locator('.menu-hint')).toHaveText('none');
  await page.locator('.menu button', { hasText: /^Status…/ }).click();
  done = listSaved(page);
  await menuItem(page, 'Final').click();
  await done;
  await expect(toast(page)).toContainText('is now “Final”');
  await expect(tag).toBeVisible();
  await expect(tag).toHaveAttribute('title', /Final/);
  await page.locator('#btn-list-menu').click();
  await expect(page.locator('.menu button', { hasText: /^Status…/ }).locator('.menu-hint')).toHaveText('Final');
  await page.keyboard.press('Escape');
  await tag.click();
  done = listSaved(page);
  await menuItem(page, name).click();
  await done;

  // Deleting a status deletes no list: the list has none again.
  await page.goto('/#/lists');
  await expect(pick(page, list.name).locator('.ls-chip .ls-name')).toHaveText(name);
  await page.locator('#btn-list-statuses').click();
  // They are in the order made, here as in the menus: the new one is last.
  await expect(dialog.locator(`.row[data-id="${made.id}"]`)).toBeVisible();
  expect(await dialog.locator('.row[data-id]').evaluateAll((rows) => rows.map((r) => r.querySelector('input').value))).toEqual(['In-Progress', 'Final', name]);
  page.once('dialog', (d) => d.accept());
  done = statusSaved(page, 'DELETE');
  await dialog.locator(`.row[data-id="${made.id}"]`).locator('button.danger, button[aria-label^="Delete"]').first().click();
  await done;
  await dialog.locator('.modal-foot button.primary').click();
  await expect(pick(page, list.name)).toHaveText('—');
  expect((await pack.fetch(list.id)).list_status_id).toBeNull();
});

test('a list that has no status is given one from its own page, by the tag beside its name', async ({ page, pack }) => {
  const list = await pack.list('Ls None', [['Sun Hat', null]]);
  expect((await pack.fetch(list.id)).list_status_id).toBeNull();
  await openList(page, list);
  // The tag is there without a status: an empty one, which says so and is the button that gives the list its first.
  const tag = page.locator('#list-status');
  await expect(tag).toBeVisible();
  await expect(tag.locator('.ls-none svg')).toBeVisible();
  await expect(tag.locator('.ls-chip')).toHaveCount(0);
  await expect(tag).toHaveAttribute('title', 'Status of this list: none. Click to give it one.');
  await tag.click();
  expect(await page.locator('.ls-menu [role="menuitem"] .menu-label').allTextContents()).toEqual(['In-Progress', 'Final', 'No status', 'Edit statuses…']);
  await expect(menuItem(page, 'No status')).toHaveAttribute('aria-current', 'true');
  let done = listSaved(page);
  await menuItem(page, 'In-Progress').click();
  expect((await done).status()).toBe(200);
  await expect(toast(page)).toContainText('is now “In-Progress”');
  await expect(tag.locator('.ls-chip')).toBeVisible();
  await expect(tag).toHaveAttribute('title', /In-Progress/);
  expect((await pack.fetch(list.id)).list_status_id).toBe(pack.ref.list_statuses.find((s) => s.name === 'In-Progress').id);
  // And back to none: the empty tag again.
  await tag.click();
  done = listSaved(page);
  await menuItem(page, 'No status').click();
  await done;
  await expect(tag.locator('.ls-none')).toBeVisible();
  // In a wide window it says what it is; the title bar is one line all the same.
  await page.setViewportSize({ width: 1900, height: 900 });
  await expect(tag.locator('.ls-none .ls-name')).toHaveText('No status');
  await expect(tag.locator('.ls-none .ls-name')).toBeVisible();
  // On a phone it is there too.
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(tag).toBeVisible();
  await tag.click();
  await expect(menuItem(page, 'Final')).toBeVisible();
});

test('on a phone the Lists page keeps the status, as its icon', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await page.goto('/#/lists');
  await expect(pick(page, 'Paris 2027').locator('.ls-chip svg')).toBeVisible();
  await expect(pick(page, 'Paris 2027').locator('.ls-name')).toBeHidden();
  await expect(pick(page, 'Paris 2027')).toHaveAttribute('title', /In-Progress/);
  // Nothing runs off the side.
  expect(await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth - m.clientWidth; })).toBeLessThanOrEqual(1);
});
